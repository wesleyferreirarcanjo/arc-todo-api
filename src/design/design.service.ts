import { randomUUID } from 'crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Response } from 'express';
import { DataSource, EntityManager, In, IsNull, Not, Repository } from 'typeorm';
import { appError } from '../errors/app-errors';
import { ProjectsService } from '../projects/projects.service';
import { MinioStorageService } from '../storage/minio-storage.service';
import { User } from '../users/user.entity';
import {
  DESIGN_MAX_DOC_BYTES,
  detectImage,
  extractMains,
  findCycle,
  isVersionConflict,
  splitComponentName,
  validateDesignDoc,
} from './design-doc.util';
import { detectFont, fontFace, MAX_FONT_BYTES, MAX_FONTS, sameFace } from './design-paint.util';
import { DesignLook, readLook } from './design-look.util';
import { DesignOrganizationService } from './design-organization.service';
import { DesignOrganizationDto, DesignPageQuery } from './dto/design-organization.dto';
import { applyDesignOps } from './design-ops.util';
import { DesignWriter, reviewFields } from './design-reviewer.util';
import {
  ApplyDesignOpsDto,
  MarkDesignPageSeenDto,
  SetDesignReviewStatusDto,
  UploadBase64Dto,
  UploadDesignFontDto,
} from './dto/design-extras.dto';
import { CreateDesignPageDto } from './dto/create-design-page.dto';
import { SaveDesignDocDto } from './dto/save-design-doc.dto';
import { UpdateDesignComponentDto } from './dto/update-design-component.dto';
import { UpdateDesignPageDto } from './dto/update-design-page.dto';
import { UpsertDesignDto } from './dto/upsert-design.dto';
import { ProjectDesignAsset } from './project-design-asset.entity';
import { ProjectDesignComponent } from './project-design-component.entity';
import { ProjectDesignPage } from './project-design-page.entity';
import { ProjectDesignVersion } from './project-design-version.entity';
import { ProjectDesign } from './project-design.entity';
import { GoalsEventsService } from '../goals/goals-events.service';
import { linkIdea } from '../ideas/idea-link';

export const AUTO_VERSION_GAP_MS = 10 * 60 * 1000;
export const AUTO_VERSION_KEEP = 50;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const designOut = (d: ProjectDesign) => ({
  id: d.id,
  project_id: d.projectId,
  title: d.title,
  created_at: d.createdAt,
  updated_at: d.updatedAt,
});

const fontOut = (a: ProjectDesignAsset) => ({ id: a.id, mime: a.mime, ...a.font! });

const componentOut = (c: ProjectDesignComponent) => ({
  id: c.id,
  name: c.name,
  path: c.path,
  main_page_id: c.mainPageId,
  main_node_id: c.mainNodeId,
  tree: c.tree,
  deleted_at: c.deletedAt,
  updated_at: c.updatedAt,
});

const requireName = (value: string, label: string): string => {
  const trimmed = value.trim();
  if (!trimmed) throw new BadRequestException(`${label} is required`);
  return trimmed;
};

function decodeBase64(value: string, max: number, tooLarge: string): Buffer {
  const data = value.replace(/^data:[^;]+;base64,/, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data) || data.length % 4 === 1) {
    throw new BadRequestException('data_base64 is not valid base64.');
  }
  if (Math.floor((data.length * 3) / 4) > max) throw new BadRequestException(tooLarge);
  return Buffer.from(data, 'base64');
}

@Injectable()
export class DesignService {
  constructor(
    @InjectRepository(ProjectDesign)
    private readonly designRepo: Repository<ProjectDesign>,
    @InjectRepository(ProjectDesignPage)
    private readonly pageRepo: Repository<ProjectDesignPage>,
    @InjectRepository(ProjectDesignAsset)
    private readonly assetRepo: Repository<ProjectDesignAsset>,
    @InjectRepository(ProjectDesignComponent)
    private readonly componentRepo: Repository<ProjectDesignComponent>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    private readonly dataSource: DataSource,
    private readonly projectsService: ProjectsService,
    private readonly organizationService: DesignOrganizationService,
    private readonly storage: MinioStorageService,
    private readonly events?: GoalsEventsService,
  ) {}

  // ponytail: kept for an hour in this process; a changed design shows its new look after that.
  private readonly looks = new Map<string, { at: number; look: Promise<DesignLook | null> }>();

  /** The colors and corners the design uses most, for pages shown in the project's look. Null without one. */
  async look(userId: string, orgId: string, projectId: string): Promise<DesignLook | null> {
    await this.projectsService.findOne(userId, orgId, projectId);
    const design = await this.designRepo.findOne({ where: { projectId } });
    if (!design) return null;
    const kept = this.looks.get(design.id);
    if (kept && Date.now() - kept.at < 3_600_000) return kept.look;
    const look = this.readLook(design.id);
    this.looks.set(design.id, { at: Date.now(), look });
    look.catch(() => this.looks.delete(design.id));
    return look;
  }

  private async readLook(designId: string): Promise<DesignLook | null> {
    const pages = await this.pageRepo.find({
      where: { designId, kind: 'screen' },
      order: { updatedAt: 'DESC' },
      take: 12,
    });
    // ponytail: buttons first, then the rest up to 400; a design can hold thousands of components.
    const components = await this.componentRepo
      .createQueryBuilder('c')
      .where('c.designId = :designId AND c.deletedAt IS NULL', { designId })
      .addSelect(`CASE WHEN c.path || ' ' || c.name ~* 'button|bot|primary|cta' THEN 0 ELSE 1 END`, 'plain')
      .orderBy('plain')
      .addOrderBy('c.id')
      .limit(400)
      .getMany();
    const boards = pages.flatMap((page) => (page.doc?.nodes ?? []) as Record<string, any>[]);
    return readLook(boards, [...components.map((row) => row.tree), ...boards]);
  }

  /** Membership check, then the design (404 for page and asset routes). */
  async requireDesign(
    userId: string,
    orgId: string,
    projectId: string,
  ): Promise<ProjectDesign> {
    await this.projectsService.findOne(userId, orgId, projectId);
    const design = await this.designRepo.findOne({ where: { projectId } });
    if (!design) {
      throw new NotFoundException('This project has no design yet');
    }
    return design;
  }

  async requirePage(
    design: ProjectDesign,
    pageId: string,
  ): Promise<ProjectDesignPage> {
    if (!UUID_RE.test(pageId)) throw new NotFoundException('Page not found');
    const page = await this.pageRepo.findOne({
      where: { id: pageId, designId: design.id },
    });
    if (!page) throw new NotFoundException('Page not found');
    return page;
  }

  async get(userId: string, orgId: string, projectId: string) {
    await this.projectsService.findOne(userId, orgId, projectId);
    const design = await this.designRepo.findOne({ where: { projectId } });
    return design ? { ...designOut(design), fonts: (await this.fontRows(design.id)).map(fontOut) } : null;
  }

  async upsert(
    userId: string,
    orgId: string,
    projectId: string,
    dto: UpsertDesignDto,
  ) {
    const project = await this.projectsService.findOne(
      userId,
      orgId,
      projectId,
    );
    const title =
      dto.title === undefined ? undefined : requireName(dto.title, 'Title');
    const saved = await this.dataSource.transaction(async (manager) => {
      let design = await manager.findOne(ProjectDesign, {
        where: { projectId },
      });
      if (design) {
        if (title !== undefined) design.title = title;
        return manager.save(design);
      }
      design = await manager.save(
        manager.create(ProjectDesign, {
          projectId,
          title: title ?? project.name,
        }),
      );
      await manager.save(
        manager.create(ProjectDesignPage, {
          designId: design.id,
          name: 'Components',
          kind: 'components',
          sortOrder: 0,
          updatedBy: userId,
        }),
      );
      return design;
    });
    return designOut(saved);
  }

  async organization(userId: string, orgId: string, projectId: string, dto?: DesignOrganizationDto) {
    const design = await this.requireDesign(userId, orgId, projectId);
    return dto ? this.organizationService.change(design, dto, userId) : this.organizationService.read(design);
  }

  async listPages(userId: string, orgId: string, projectId: string, query?: DesignPageQuery) {
    const design = await this.requireDesign(userId, orgId, projectId);
    return this.organizationService.pages(design, query, undefined, undefined, false, userId);
  }

  async createPage(
    userId: string,
    orgId: string,
    projectId: string,
    dto: CreateDesignPageDto,
    tx?: EntityManager,
  ) {
    const design = await this.requireDesign(userId, orgId, projectId);
    const name = requireName(dto.name, 'Name');
    let ideaProjectId: string | undefined;
    const made = await this.organizationService.locked(design, async manager => {
      if (dto.folder_id) {
        const folders = await manager.query(
          'SELECT id FROM project_design_folders WHERE design_id=$1 AND id=$2',
          [design.id, dto.folder_id],
        );
        if (!folders.length) throw new BadRequestException('Invalid destination folder');
      }
      const [page] = await manager.query(
        `INSERT INTO project_design_pages(design_id,name,kind,sort_order,updated_by,folder_id)
         SELECT $1,$2,'screen',COALESCE(MAX(sort_order),0)+1,$3,$4
         FROM project_design_pages WHERE design_id=$1 RETURNING id`,
        [design.id, name, userId, dto.folder_id],
      );
      await this.organizationService.links(manager, design, [page.id], 'tag', dto.tag_ids);
      await this.organizationService.links(manager, design, [page.id], 'task', dto.task_ids);
      if (dto.idea_id) {
        ideaProjectId = await linkIdea(manager, userId, { ideaId: dto.idea_id, kind: 'design', refId: page.id }, { orgId });
      }
      return this.organizationService.pageOut(design, page.id, true, manager, userId);
    }, tx);
    if (ideaProjectId) this.events?.idea(ideaProjectId, dto.idea_id!);
    return made;
  }

  async getPage(userId: string, orgId: string, projectId: string, pageId: string) {
    const design = await this.requireDesign(userId, orgId, projectId);
    if (!UUID_RE.test(pageId)) throw new NotFoundException('Page not found');
    return this.organizationService.pageOut(design, pageId, true, undefined, userId);
  }

  async updatePage(
    userId: string,
    orgId: string,
    projectId: string,
    pageId: string,
    dto: UpdateDesignPageDto,
  ) {
    const design = await this.requireDesign(userId, orgId, projectId);
    if (!UUID_RE.test(pageId)) throw new NotFoundException('Page not found');
    return this.organizationService.locked(design, async manager => {
      const page = await this.organizationService.pageOut(design, pageId, false, manager);
      if (dto.sort_order != null) {
        if (page.kind === 'components' && dto.sort_order !== 0) {
          throw new BadRequestException('The Components page cannot be moved.');
        }
        await manager.query('UPDATE project_design_pages SET sort_order=$2 WHERE id=$1', [pageId, dto.sort_order]);
      }
      if (dto.name != null) {
        await manager.update(ProjectDesignPage, pageId, { name: requireName(dto.name, 'Name') });
      }
      return this.organizationService.pageOut(design, pageId, false, manager, userId);
    });
  }

  /** BR-DESIGN-18: the caller's seen version only rises and never passes the page version. */
  async markSeen(
    userId: string,
    orgId: string,
    projectId: string,
    pageId: string,
    dto: MarkDesignPageSeenDto,
  ) {
    const design = await this.requireDesign(userId, orgId, projectId);
    const page = await this.requirePage(design, pageId);
    const [row] = await this.dataSource.query(
      `INSERT INTO project_design_page_views(page_id,user_id,seen_version,seen_at)
       SELECT id,$2,LEAST($3,version),now() FROM project_design_pages WHERE id=$1
       ON CONFLICT (page_id,user_id) DO UPDATE SET
         seen_version=GREATEST(project_design_page_views.seen_version, EXCLUDED.seen_version),
         seen_at=now()
       RETURNING seen_version`,
      [page.id, userId, dto.version],
    );
    return { seen_version: row.seen_version as number };
  }

  /** BR-DESIGN-19: a person (never an agent tool) sets or clears the page's review status. */
  async setReviewStatus(
    userId: string,
    orgId: string,
    projectId: string,
    pageId: string,
    dto: SetDesignReviewStatusDto,
  ) {
    const design = await this.requireDesign(userId, orgId, projectId);
    await this.requirePage(design, pageId);
    return this.dataSource.transaction(async (manager) => {
      const page = await manager.findOne(ProjectDesignPage, {
        where: { id: pageId, designId: design.id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!page) throw new NotFoundException('Page not found');
      await manager.update(
        ProjectDesignPage,
        page.id,
        reviewFields(dto.status, dto.note, page.version, userId, new Date()),
      );
      return this.organizationService.pageOut(design, pageId, false, manager, userId);
    });
  }

  async removePage(
    userId: string,
    orgId: string,
    projectId: string,
    pageId: string,
  ): Promise<void> {
    const design = await this.requireDesign(userId, orgId, projectId);
    const page = await this.requirePage(design, pageId);
    if (page.kind === 'components') {
      throw new BadRequestException('The Components page cannot be deleted.');
    }
    await this.pageRepo.remove(page);
  }

  async saveDoc(
    userId: string,
    orgId: string,
    projectId: string,
    pageId: string,
    dto: SaveDesignDocDto,
  ) {
    const design = await this.requireDesign(userId, orgId, projectId);
    await this.requirePage(design, pageId);
    const invalid = validateDesignDoc(dto.doc);
    if (invalid) throw new BadRequestException(invalid);
    if (Buffer.byteLength(JSON.stringify(dto.doc)) > DESIGN_MAX_DOC_BYTES) {
      throw new BadRequestException('This page is too large to save (5 MB max).');
    }
    return this.dataSource.transaction(async (manager) => {
      const page = await manager.findOne(ProjectDesignPage, {
        where: { id: pageId, designId: design.id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!page) throw new NotFoundException('Page not found');
      await this.assertFresh(manager, page, dto.base_version);
      return this.commitDoc(manager, page, dto.doc, userId);
    });
  }

  /**
   * Single write path for page content: every save, agent op and restore ends here.
   * BR-DESIGN-17: `by` labels an agent write; any write without it clears the label.
   */
  async commitDoc(
    manager: EntityManager,
    page: ProjectDesignPage,
    doc: Record<string, unknown>,
    userId: string,
    by?: DesignWriter,
  ) {
    page.doc = doc;
    page.version += 1;
    page.updatedBy = userId;
    page.updatedByAgent = by?.agentName ?? null;
    page.updatedTaskRef = by?.taskRef ?? null;
    const saved = await manager.save(page);
    await this.syncComponents(manager, page.designId, page.id, doc);
    return { version: saved.version, updated_at: saved.updatedAt };
  }

  /** Throws 409 naming the last editor when baseVersion is stale. */
  async assertFresh(
    manager: EntityManager,
    page: ProjectDesignPage,
    baseVersion: number,
  ): Promise<void> {
    if (!isVersionConflict(baseVersion, page.version)) return;
    const editor = page.updatedBy
      ? await manager.findOne(User, {
          where: { id: page.updatedBy },
          select: ['id', 'username'],
        })
      : null;
    throw new ConflictException({
      message: 'This page changed somewhere else.',
      current_version: page.version,
      updated_by_name: editor?.username ?? null,
      updated_at: page.updatedAt,
    });
  }

  async applyOps(
    userId: string,
    orgId: string,
    projectId: string,
    pageId: string,
    dto: ApplyDesignOpsDto,
  ) {
    const design = await this.requireDesign(userId, orgId, projectId);
    await this.requirePage(design, pageId);
    return this.dataSource.transaction(async (manager) => {
      const page = await manager.findOne(ProjectDesignPage, {
        where: { id: pageId, designId: design.id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!page) throw new NotFoundException('Page not found');
      await this.assertFresh(manager, page, dto.base_version);
      const result = applyDesignOps(
        page.doc as { schema: number; nodes: Record<string, unknown>[] },
        dto.ops,
        randomUUID,
      );
      if ('error' in result) throw new BadRequestException(result.error);
      if (
        Buffer.byteLength(JSON.stringify(result.doc)) > DESIGN_MAX_DOC_BYTES
      ) {
        throw new BadRequestException(
          'This page is too large to save (5 MB max).',
        );
      }
      const by = { agentName: dto.agent_name, taskRef: dto.task_ref };
      // BR-DESIGN-17: keep the doc from before the ops, under the BR-DESIGN-11 10-minute rule.
      await this.saveVersion(manager, page, { name: null, auto: true, userId, by, gap: true });
      const saved = await this.commitDoc(manager, page, result.doc, userId, by);
      await this.organizationService.attachGoal(manager, design, page, userId, dto.task_ref);
      return { version: saved.version, created_ids: result.createdIds };
    });
  }

  /**
   * BR-DESIGN-11: stores the page's current doc as a version. With `gap`, an automatic one is
   * skipped (the newest automatic is returned) when that one is under 10 minutes old; only the
   * newest 50 automatic versions per page are kept.
   */
  async saveVersion(
    manager: EntityManager,
    page: ProjectDesignPage,
    opts: { name: string | null; auto: boolean; userId: string; by?: DesignWriter; gap?: boolean },
  ) {
    const repo = manager.getRepository(ProjectDesignVersion);
    if (opts.auto && opts.gap) {
      const latest = await repo.findOne({
        where: { pageId: page.id, auto: true },
        order: { createdAt: 'DESC' },
      });
      if (latest && Date.now() - latest.createdAt.getTime() < AUTO_VERSION_GAP_MS) {
        return latest;
      }
    }
    const saved = await repo.save(
      repo.create({
        pageId: page.id,
        name: opts.name,
        auto: opts.auto,
        doc: page.doc,
        pageVersion: page.version,
        authorId: opts.userId,
        agentName: opts.by?.agentName ?? null,
        taskRef: opts.by?.taskRef ?? null,
      }),
    );
    if (opts.auto) {
      // ponytail: 50 automatic versions per page; upgrade to age-based thinning if more history is needed.
      const old = await repo.find({
        where: { pageId: page.id, auto: true },
        select: ['id'],
        order: { createdAt: 'DESC' },
        skip: AUTO_VERSION_KEEP,
      });
      if (old.length) await repo.delete(old.map((o) => o.id));
    }
    return saved;
  }

  async uploadAssetBase64(
    userId: string,
    orgId: string,
    projectId: string,
    dto: UploadBase64Dto,
  ) {
    const buffer = decodeBase64(dto.data_base64, MAX_IMAGE_BYTES, 'Images must be 20 MB or smaller.');
    return this.uploadAsset(userId, orgId, projectId, {
      buffer,
      size: buffer.length,
    } as Express.Multer.File);
  }

  /**
   * BR-DESIGN-07: component snapshots are written only here, inside the page
   * save transaction. BR-DESIGN-08: a cycle rolls back the whole save.
   */
  private async syncComponents(
    manager: EntityManager,
    designId: string,
    pageId: string,
    doc: unknown,
  ): Promise<void> {
    const mains = extractMains(doc);
    const seen = new Set<string>();
    for (const m of mains) {
      if (seen.has(m.id)) {
        throw new BadRequestException(
          'Each main component can only appear once.',
        );
      }
      seen.add(m.id);
    }
    const existing = await manager.find(ProjectDesignComponent, {
      where: { designId },
    });
    const byId = new Map(existing.map((c) => [c.id, c]));
    for (const m of mains) {
      const row = byId.get(m.id);
      if (!row && (await manager.findOne(ProjectDesignComponent, { where: { id: m.id } }))) {
        throw new BadRequestException('This component belongs to another design.');
      }
      const { path, name } = splitComponentName(m.name);
      const next = row ?? manager.create(ProjectDesignComponent, { id: m.id, designId });
      next.name = name || 'Component';
      next.path = path;
      next.mainPageId = pageId;
      next.mainNodeId = m.nodeId;
      next.tree = m.tree;
      next.deletedAt = null;
      byId.set(m.id, await manager.save(next));
    }
    for (const row of existing) {
      if (row.mainPageId === pageId && !seen.has(row.id) && !row.deletedAt) {
        row.deletedAt = new Date();
        await manager.save(row);
      }
    }
    const cycle = findCycle([...byId.values()]);
    if (cycle) {
      throw new BadRequestException("A component can't contain a copy of itself.");
    }
  }

  async listComponents(
    userId: string,
    orgId: string,
    projectId: string,
    include?: unknown,
    ids?: unknown,
  ) {
    const design = await this.requireDesign(userId, orgId, projectId);
    if (ids !== undefined) {
      const wanted = typeof ids === 'string' ? ids.split(',') : [];
      if (
        include !== undefined ||
        !wanted.length ||
        wanted.length > 50 ||
        !wanted.every((id) => UUID_RE.test(id))
      ) {
        throw new BadRequestException('ids must be 1 to 50 component ids.');
      }
      const chosen = await this.componentRepo.find({
        where: { designId: design.id, id: In(wanted), deletedAt: IsNull() },
        order: { path: 'ASC', name: 'ASC' },
      });
      return chosen.map(componentOut);
    }
    if (include === 'summary') {
      return this.componentRepo.find({
        select: { id: true, name: true, path: true, updatedAt: true },
        where: { designId: design.id, deletedAt: IsNull() },
        order: { path: 'ASC', name: 'ASC' },
      });
    }
    if (include !== undefined) {
      throw new BadRequestException('include must be summary.');
    }
    const rows = await this.componentRepo.find({
      where: { designId: design.id },
      order: { path: 'ASC', name: 'ASC' },
    });
    return rows.map(componentOut);
  }

  async updateComponent(
    userId: string,
    orgId: string,
    projectId: string,
    componentId: string,
    dto: UpdateDesignComponentDto,
  ) {
    const design = await this.requireDesign(userId, orgId, projectId);
    if (!UUID_RE.test(componentId)) throw new NotFoundException('Component not found');
    const row = await this.componentRepo.findOne({
      where: { id: componentId, designId: design.id },
    });
    if (!row) throw new NotFoundException('Component not found');
    if (dto.name !== undefined) row.name = requireName(dto.name, 'Name');
    if (dto.path !== undefined) row.path = dto.path.trim();
    return componentOut(await this.componentRepo.save(row));
  }

  async uploadAsset(
    userId: string,
    orgId: string,
    projectId: string,
    file: Express.Multer.File | undefined,
  ) {
    const design = await this.requireDesign(userId, orgId, projectId);
    if (!file?.buffer?.length) {
      throw new BadRequestException(
        'Only PNG, JPEG, WebP or GIF images can be added.',
      );
    }
    if (file.size > MAX_IMAGE_BYTES) {
      throw new BadRequestException('Images must be 20 MB or smaller.');
    }
    const info = detectImage(file.buffer);
    if (!info) {
      throw new BadRequestException(
        'Only PNG, JPEG, WebP or GIF images can be added.',
      );
    }
    const asset = await this.storeAsset(design.id, userId, file.buffer, info);
    return {
      id: asset.id,
      mime: asset.mime,
      width: asset.width,
      height: asset.height,
    };
  }

  private storeAsset(
    designId: string,
    userId: string,
    buffer: Buffer,
    info: Pick<ProjectDesignAsset, 'mime' | 'width' | 'height'> & Partial<Pick<ProjectDesignAsset, 'font'>>,
  ): Promise<ProjectDesignAsset> {
    const id = randomUUID();
    const objectKey = `designs/${designId}/${id}`;
    return this.storage.withR2Space(buffer.length, async (bucket, tx) => {
      await this.storage.putObject(objectKey, buffer, info.mime, bucket).catch(() => {
        throw appError('FILE_STORAGE_UNAVAILABLE');
      });
      try {
        return await tx.save(
          this.assetRepo.create({
            id,
            designId,
            objectKey,
            bucket,
            mime: info.mime,
            sizeBytes: buffer.length,
            width: info.width,
            height: info.height,
            font: info.font ?? null,
            createdBy: userId,
          }),
        );
      } catch (error) {
        await this.storage.deleteObjects([{ objectKey, bucket }]);
        throw error;
      }
    });
  }

  private fontRows(designId: string): Promise<ProjectDesignAsset[]> {
    return this.assetRepo.find({ where: { designId, font: Not(IsNull()) }, order: { createdAt: 'ASC' } });
  }

  /** BR-DESIGN-23: a font belongs to one design; sending the same face again returns the stored one. */
  async uploadFont(userId: string, orgId: string, projectId: string, dto: UploadDesignFontDto) {
    const design = await this.requireDesign(userId, orgId, projectId);
    const face = fontFace({ ...dto });
    if (typeof face === 'string') throw new BadRequestException(face);
    const buffer = decodeBase64(dto.data_base64, MAX_FONT_BYTES, 'Fonts must be 5 MB or smaller.');
    const mime = detectFont(buffer);
    if (!mime) throw new BadRequestException('Only WOFF2, WOFF, TTF or OTF fonts can be added.');
    const rows = await this.fontRows(design.id);
    const known = rows.find((r) => sameFace(r.font!, face));
    if (known) return fontOut(known);
    if (rows.length >= MAX_FONTS) throw new BadRequestException(`A design holds up to ${MAX_FONTS} font files.`);
    return fontOut(await this.storeAsset(design.id, userId, buffer, { mime, width: null, height: null, font: face }));
  }

  async streamAsset(
    userId: string,
    orgId: string,
    projectId: string,
    assetId: string,
    res: Response,
  ): Promise<void> {
    const design = await this.requireDesign(userId, orgId, projectId);
    if (!UUID_RE.test(assetId)) throw new NotFoundException('Image not found');
    const asset = await this.assetRepo.findOne({
      where: { id: assetId, designId: design.id },
    });
    if (!asset) throw new NotFoundException('Image not found');
    const { stream } = await this.storage.getObjectStream(asset.objectKey, asset.bucket ?? undefined);
    res.setHeader('Content-Type', asset.mime);
    res.setHeader('Content-Length', String(asset.sizeBytes));
    res.setHeader('Cache-Control', 'private, max-age=3600');
    stream.pipe(res);
  }
}
