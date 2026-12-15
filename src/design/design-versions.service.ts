import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, Repository } from 'typeorm';
import { User } from '../users/user.entity';
import { DesignService } from './design.service';
import {
  CreateDesignVersionDto,
  RestoreDesignVersionDto,
} from './dto/design-extras.dto';
import { ProjectDesignPage } from './project-design-page.entity';
import { ProjectDesignVersion } from './project-design-version.entity';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const AUTO_VERSION_GAP_MS = 10 * 60 * 1000;
export const AUTO_VERSION_KEEP = 50;

@Injectable()
export class DesignVersionsService {
  constructor(
    @InjectRepository(ProjectDesignVersion)
    private readonly repo: Repository<ProjectDesignVersion>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    private readonly dataSource: DataSource,
    private readonly design: DesignService,
  ) {}

  private async out(v: ProjectDesignVersion[], withDoc: boolean) {
    const ids = [...new Set(v.map((x) => x.authorId).filter((x): x is string => !!x))];
    const users = ids.length
      ? await this.userRepo.find({ where: { id: In(ids) }, select: ['id', 'username'] })
      : [];
    const names = new Map(users.map((u) => [u.id, u.username]));
    return v.map((x) => ({
      id: x.id,
      page_id: x.pageId,
      name: x.name,
      auto: x.auto,
      page_version: x.pageVersion,
      author_id: x.authorId,
      author_name: x.authorId ? (names.get(x.authorId) ?? null) : null,
      created_at: x.createdAt,
      ...(withDoc ? { doc: x.doc } : {}),
    }));
  }

  async list(userId: string, orgId: string, projectId: string, pageId: string) {
    const design = await this.design.requireDesign(userId, orgId, projectId);
    await this.design.requirePage(design, pageId);
    const rows = await this.repo.find({
      where: { pageId },
      select: ['id', 'pageId', 'name', 'auto', 'pageVersion', 'authorId', 'createdAt'],
      order: { createdAt: 'DESC' },
    });
    return this.out(rows, false);
  }

  async get(
    userId: string,
    orgId: string,
    projectId: string,
    pageId: string,
    versionId: string,
  ) {
    const design = await this.design.requireDesign(userId, orgId, projectId);
    await this.design.requirePage(design, pageId);
    if (!UUID_RE.test(versionId)) throw new NotFoundException('Version not found');
    const row = await this.repo.findOne({ where: { id: versionId, pageId } });
    if (!row) throw new NotFoundException('Version not found');
    return (await this.out([row], true))[0];
  }

  /** Snapshots the page's current doc. Automatic ones obey the 10 minute gap. */
  async create(
    userId: string,
    orgId: string,
    projectId: string,
    pageId: string,
    dto: CreateDesignVersionDto,
  ) {
    const design = await this.design.requireDesign(userId, orgId, projectId);
    const page = await this.design.requirePage(design, pageId);
    if (dto.auto) {
      const latest = await this.repo.findOne({
        where: { pageId, auto: true },
        order: { createdAt: 'DESC' },
      });
      if (latest && Date.now() - latest.createdAt.getTime() < AUTO_VERSION_GAP_MS) {
        return (await this.out([latest], false))[0];
      }
    }
    const name = dto.auto ? null : dto.name?.trim() || null;
    if (!dto.auto && !name) {
      throw new BadRequestException('Give the version a name.');
    }
    const saved = await this.insert(page, name, dto.auto, userId);
    return (await this.out([saved], false))[0];
  }

  private async insert(
    page: ProjectDesignPage,
    name: string | null,
    auto: boolean,
    userId: string,
    repo: Repository<ProjectDesignVersion> = this.repo,
  ) {
    const saved = await repo.save(
      repo.create({
        pageId: page.id,
        name,
        auto,
        doc: page.doc,
        pageVersion: page.version,
        authorId: userId,
      }),
    );
    if (auto) {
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

  /** Keeps the current doc as an automatic version, then writes the old doc through the normal save path. */
  async restore(
    userId: string,
    orgId: string,
    projectId: string,
    pageId: string,
    versionId: string,
    dto: RestoreDesignVersionDto,
  ) {
    const design = await this.design.requireDesign(userId, orgId, projectId);
    await this.design.requirePage(design, pageId);
    if (!UUID_RE.test(versionId)) throw new NotFoundException('Version not found');
    return this.dataSource.transaction(async (manager) => {
      const version = await manager.findOne(ProjectDesignVersion, {
        where: { id: versionId, pageId },
      });
      if (!version) throw new NotFoundException('Version not found');
      const page = await manager.findOne(ProjectDesignPage, {
        where: { id: pageId, designId: design.id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!page) throw new NotFoundException('Page not found');
      await this.design.assertFresh(manager, page, dto.base_version);
      await this.insert(
        page,
        null,
        true,
        userId,
        manager.getRepository(ProjectDesignVersion),
      );
      return this.design.commitDoc(manager, page, version.doc, userId);
    });
  }
}
