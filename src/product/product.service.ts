import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { appError } from '../errors/app-errors';
import { ProjectsService } from '../projects/projects.service';
import { UpdateProductDto } from './dto/update-product.dto';
import { ProductRecord, ProjectProduct } from './product-record.entity';
import { planProductPatch } from './product-record.util';

export interface ProductQuery {
  q?: string;
  kind?: string;
  parentId?: string;
  ids?: string;
  fields?: string;
  cursor?: string;
  limit?: string;
}

const FIELD_COLUMNS = {
  id: 'r.id',
  kind: 'r.kind',
  parentId: 'r.parent_id',
  title: 'r.title',
  summary: 'r.summary',
  links: 'r.links',
  hash: 'r.hash',
  body: 'r.body',
  updatedAt: 'r.updated_at',
} as const;
type ProductField = keyof typeof FIELD_COLUMNS;
const INDEX_FIELDS: ProductField[] = ['id', 'kind', 'parentId', 'title', 'summary', 'links', 'hash'];
const MAX_IDS = 50;

const splitList = (v?: string) =>
  (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);

const MAP_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;
function checkMapId(mapId: string): void {
  if (!MAP_ID.test(mapId)) {
    throw appError('VAL_REQUEST', 'Map id must be 1-63 lowercase letters, digits or hyphens.');
  }
}

@Injectable()
export class ProductService {
  constructor(
    @InjectRepository(ProjectProduct)
    private readonly productRepo: Repository<ProjectProduct>,
    @InjectRepository(ProductRecord)
    private readonly recordRepo: Repository<ProductRecord>,
    private readonly dataSource: DataSource,
    private readonly projectsService: ProjectsService,
  ) {}

  /** Every Product map of the project, by name; no records. */
  async listMaps(userId: string, orgId: string, projectId: string) {
    await this.projectsService.findOne(userId, orgId, projectId);
    const maps = await this.productRepo.find({ where: { projectId }, order: { name: 'ASC' } });
    return {
      items: maps.map((m) => ({
        id: m.mapId,
        name: m.name,
        revision: m.revision,
        updatedAt: m.updatedAt,
      })),
    };
  }

  /** Deletes one map and all its records. */
  async removeMap(userId: string, orgId: string, projectId: string, mapId: string) {
    await this.projectsService.findOne(userId, orgId, projectId);
    checkMapId(mapId);
    const result = await this.productRepo.delete({ projectId, mapId });
    if (!result.affected) throw appError('SYS_NOT_FOUND', `No Product map ${mapId} in this project.`);
    return { deleted: mapId };
  }

  /** Paged index by default; ids + fields fetch exact records, body included only then. */
  async read(userId: string, orgId: string, projectId: string, mapId: string, query: ProductQuery) {
    await this.projectsService.findOne(userId, orgId, projectId);
    checkMapId(mapId);
    const ids = splitList(query.ids);
    const fields = splitList(query.fields);
    if (ids.length > MAX_IDS) throw appError('VAL_REQUEST', `Ask for at most ${MAX_IDS} ids at once.`);
    const unknown = fields.find((f) => !(f in FIELD_COLUMNS));
    if (unknown) throw appError('VAL_REQUEST', `${unknown} is not a Product field.`);
    const picked = (fields.length ? fields : INDEX_FIELDS) as ProductField[];
    if (picked.includes('body') && ids.length === 0) {
      throw appError('VAL_REQUEST', 'Read body only for the ids you need.');
    }
    const limit = Math.min(Math.max(Number(query.limit) || 100, 1), 200);

    const product = await this.productRepo.findOne({ where: { projectId, mapId } });
    const revision = product?.revision ?? 0;
    if (!product) return { revision, name: null, items: [], next: null };

    const qb = this.recordRepo
      .createQueryBuilder('r')
      .select('r.id', 'id')
      .where('r.project_id = :projectId AND r.map_id = :mapId', { projectId, mapId });
    for (const f of picked) if (f !== 'id') qb.addSelect(FIELD_COLUMNS[f], f);
    if (ids.length) qb.andWhere('r.id IN (:...ids)', { ids });
    if (query.kind) qb.andWhere('r.kind = :kind', { kind: query.kind });
    if (query.parentId) qb.andWhere('r.parent_id = :parentId', { parentId: query.parentId });
    const q = query.q?.trim().toLowerCase().slice(0, 200);
    if (q) {
      qb.andWhere("r.search_text LIKE :q ESCAPE '\\'", {
        q: `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`,
      });
    }
    if (query.cursor) qb.andWhere('r.id > :cursor', { cursor: query.cursor });
    const rows: Record<string, unknown>[] = await qb
      .orderBy('r.id', 'ASC')
      .limit(limit + 1)
      .getRawMany();
    const page = rows.slice(0, limit);
    const items = page.map((row) => {
      const out: Record<string, unknown> = {};
      for (const f of picked) out[f] = row[f];
      return out;
    });
    const next = rows.length > limit ? String(page[page.length - 1].id) : null;
    return { revision, name: product.name, items, next };
  }

  /** Merge changed records in one transaction; a stale base or bad record changes nothing. */
  async update(
    userId: string,
    orgId: string,
    projectId: string,
    mapId: string,
    dto: UpdateProductDto,
  ) {
    await this.projectsService.findOne(userId, orgId, projectId);
    checkMapId(mapId);
    const name = dto.name?.trim();
    if (dto.name !== undefined && !name) throw appError('VAL_REQUEST', 'Map name cannot be empty.');
    return this.dataSource.transaction(async (manager) => {
      // Serializes writers, including two first writes of one new map.
      await manager.query('SELECT id FROM projects WHERE id = $1 FOR UPDATE', [projectId]);
      const product = await manager.findOne(ProjectProduct, { where: { projectId, mapId } });
      const current = product?.revision ?? 0;
      if (dto.base_revision !== current) {
        throw appError(
          'SYS_CONFLICT',
          `Product map ${mapId} changed since your last read and is now at revision ${current}. Read the records you need again and retry.`,
          { revision: current },
        );
      }
      if (!product && !name) throw appError('VAL_REQUEST', `Give the new map ${mapId} a name.`);
      const existing = await manager
        .createQueryBuilder(ProductRecord, 'r')
        .select(['r.id', 'r.parentId', 'r.hash'])
        .where('r.project_id = :projectId AND r.map_id = :mapId', { projectId, mapId })
        .getMany();
      const plan = planProductPatch(existing, dto.upserts ?? []);
      if ('error' in plan) throw appError('VAL_REQUEST', plan.error);
      const { changed, unchangedIds } = plan.ok;
      const renamed = !!name && name !== product?.name;
      if (changed.length === 0 && !renamed) {
        return { revision: current, changedIds: [], unchangedCount: unchangedIds.length };
      }
      const revision = current + 1;
      // The map row goes first: records reference it.
      await manager.upsert(
        ProjectProduct,
        { projectId, mapId, name: name ?? product!.name, revision },
        ['projectId', 'mapId'],
      );
      if (changed.length === 0) {
        return { revision, changedIds: [], unchangedCount: unchangedIds.length };
      }
      await manager.upsert(
        ProductRecord,
        changed.map((r) => ({
          projectId,
          mapId,
          id: r.id,
          kind: r.kind,
          parentId: r.parentId,
          title: r.title,
          summary: r.summary,
          links: r.links,
          body: r.body,
          hash: r.hash,
          searchText: r.searchText,
          updatedBy: userId,
        })) as QueryDeepPartialEntity<ProductRecord>[],
        ['projectId', 'mapId', 'id'],
      );
      return {
        revision,
        changedIds: changed.map((r) => r.id),
        unchangedCount: unchangedIds.length,
      };
    });
  }
}
