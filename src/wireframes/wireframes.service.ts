import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { appError } from '../errors/app-errors';
import { GoalsEventsService } from '../goals/goals-events.service';
import { linkIdea } from '../ideas/idea-link';
import { ProjectsService } from '../projects/projects.service';
import {
  DEFAULT_WIREFRAME_HTML,
  assertWireframeHtml,
} from './default-wireframe-html';
import { CreateProjectWireframeDto } from './dto/create-project-wireframe.dto';
import { UpdateProjectWireframeDto } from './dto/update-project-wireframe.dto';
import { ProjectWireframe } from './project-wireframe.entity';
import {
  applyWireframeEdits,
  WireframeEditError,
  wireframeOutline,
  wireframeRevision,
  wireframeSlice,
} from './wireframe-edits.util';

export interface WireframeReadOptions {
  include?: unknown;
  q?: unknown;
  start?: unknown;
  limit?: unknown;
}

/** Query values arrive as strings (or arrays when repeated). */
function queryInt(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !/^\d{1,9}$/.test(value)) {
    throw appError('WIRE_READ_OPTIONS');
  }
  return Number(value);
}

export type ProjectWireframeSummary = Pick<
  ProjectWireframe,
  'id' | 'title' | 'createdAt' | 'updatedAt'
>;

@Injectable()
export class WireframesService {
  constructor(
    @InjectRepository(ProjectWireframe)
    private readonly wireframeRepository: Repository<ProjectWireframe>,
    private readonly projectsService: ProjectsService,
    private readonly events?: GoalsEventsService,
  ) {}

  private requireTitle(title: string): string {
    const trimmed = title.trim();
    if (!trimmed) {
      throw appError('WIRE_TITLE_REQUIRED');
    }
    return trimmed;
  }

  private requireHtml(html: string): string {
    try {
      return assertWireframeHtml(html);
    } catch (err) {
      throw appError('WIRE_INVALID_HTML');
    }
  }

  async findAll(
    userId: string,
    orgId: string,
    projectId: string,
  ): Promise<ProjectWireframeSummary[]> {
    await this.projectsService.findOne(userId, orgId, projectId);
    return this.wireframeRepository.find({
      where: { projectId },
      select: ['id', 'title', 'createdAt', 'updatedAt'],
      order: { updatedAt: 'DESC' },
    });
  }

  async create(
    userId: string,
    orgId: string,
    projectId: string,
    dto: CreateProjectWireframeDto,
  ): Promise<ProjectWireframe> {
    await this.projectsService.findOne(userId, orgId, projectId);

    const html =
      dto.html === undefined
        ? DEFAULT_WIREFRAME_HTML
        : this.requireHtml(dto.html);

    const wireframe = this.wireframeRepository.create({
      projectId,
      title: this.requireTitle(dto.title),
      html,
      createdById: userId,
    });

    const ideaId = dto.idea_id;
    if (!ideaId) return this.wireframeRepository.save(wireframe);
    const saved = await this.wireframeRepository.manager.transaction(async (manager) => {
      const made = await manager.save(wireframe);
      await linkIdea(manager, userId, { ideaId, kind: 'wireframe', refId: made.id }, { orgId, projectId });
      return made;
    });
    this.events?.idea(projectId, ideaId);
    return saved;
  }

  async findOne(
    userId: string,
    orgId: string,
    projectId: string,
    wireframeId: string,
  ): Promise<ProjectWireframe> {
    await this.projectsService.findOne(userId, orgId, projectId);

    const wireframe = await this.wireframeRepository.findOne({
      where: { id: wireframeId, projectId },
    });
    if (!wireframe) {
      throw appError('WIRE_NOT_FOUND');
    }
    return wireframe;
  }

  async read(
    userId: string,
    orgId: string,
    projectId: string,
    wireframeId: string,
    options: WireframeReadOptions,
  ) {
    const wireframe = await this.findOne(userId, orgId, projectId, wireframeId);
    const { include, q } = options;
    if (include === undefined) return wireframe;

    const { id, title, html } = wireframe;
    const revision = wireframeRevision(html);
    if (include === 'outline') {
      return { id, title, revision, length: html.length, ...wireframeOutline(html) };
    }
    if (include !== 'slice' || (q !== undefined && typeof q !== 'string')) {
      throw appError('WIRE_READ_OPTIONS');
    }
    return {
      revision,
      ...wireframeSlice(html, {
        q,
        start: queryInt(options.start),
        limit: queryInt(options.limit),
      }),
    };
  }

  async update(
    userId: string,
    orgId: string,
    projectId: string,
    wireframeId: string,
    dto: UpdateProjectWireframeDto,
  ) {
    const { edits, base_revision: base } = dto;
    if (edits && (dto.html !== undefined || !base)) {
      throw appError(
        'WIRE_EDIT_REJECTED',
        'Send edits with base_revision and without html.',
      );
    }
    await this.projectsService.findOne(userId, orgId, projectId);
    const title =
      dto.title === undefined ? undefined : this.requireTitle(dto.title);
    const html =
      dto.html === undefined ? undefined : this.requireHtml(dto.html);
    const where = { id: wireframeId, projectId };

    return this.wireframeRepository.manager.transaction(async (manager) => {
      const repo = manager.getRepository(ProjectWireframe);
      const current = await repo.findOne({
        where,
        lock: { mode: 'pessimistic_write' },
      });
      if (!current) {
        throw appError('WIRE_NOT_FOUND');
      }
      if (base) {
        const revision = wireframeRevision(current.html);
        if (revision !== base) {
          throw appError('WIRE_STALE_REVISION', undefined, { revision });
        }
      }

      let nextHtml = html;
      if (edits) {
        try {
          nextHtml = applyWireframeEdits(current.html, edits);
        } catch (err) {
          if (!(err instanceof WireframeEditError)) throw err;
          throw appError('WIRE_EDIT_REJECTED', err.message);
        }
      }

      const patch: { title?: string; html?: string } = {};
      if (title !== undefined && title !== current.title) patch.title = title;
      if (nextHtml !== undefined && nextHtml !== current.html) {
        patch.html = nextHtml;
      }
      const changed = Object.keys(patch).length > 0;
      if (changed) await repo.update(where, patch);

      if (edits) {
        const stored = nextHtml as string;
        return {
          id: current.id,
          revision: wireframeRevision(stored),
          changed,
          length: stored.length,
        };
      }
      return changed ? repo.findOneOrFail({ where }) : current;
    });
  }

  async remove(
    userId: string,
    orgId: string,
    projectId: string,
    wireframeId: string,
  ): Promise<void> {
    const wireframe = await this.findOne(userId, orgId, projectId, wireframeId);
    await this.wireframeRepository.remove(wireframe);
  }
}
