import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In } from 'typeorm';
import { formatTaskDisplayId } from '../common/utils/acronym.util';
import { appError } from '../errors/app-errors';
import { ProjectSystem } from '../goals/project-system.entity';
import { Project } from '../projects/project.entity';
import { ProjectAccessService } from '../projects/project-access.service';
import { ProjectsService } from '../projects/projects.service';
import { Task } from '../tasks/task.entity';
import {
  assertBlocks,
  BlockError,
  carryAnswers,
  copyText,
  patchAnswers,
  stateOf,
  summarize,
} from './discussion-blocks.util';
import { ProjectDiscussion } from './discussion.entity';
import { CreateDiscussionDto, UpdateDiscussionDto } from './dto/discussion.dto';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

@Injectable()
export class DiscussionsService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly projectsService: ProjectsService,
    private readonly projectAccessService: ProjectAccessService,
  ) {}

  private get repository() {
    return this.dataSource.getRepository(ProjectDiscussion);
  }

  async findAll(userId: string, orgId: string, projectId: string) {
    await this.projectsService.findOne(userId, orgId, projectId);
    const rows = await this.repository.find({
      where: { projectId },
      select: ['id', 'title', 'revision', 'state', 'systemId', 'taskIds', 'updatedAt'],
      order: { updatedAt: 'DESC' },
    });
    return rows.map((d) => ({
      id: d.id,
      title: d.title,
      revision: d.revision,
      state: d.state,
      system_id: d.systemId,
      task_ids: d.taskIds,
      updated_at: d.updatedAt,
    }));
  }

  async findOne(userId: string, orgId: string, projectId: string, id: string) {
    const project = await this.projectsService.findOne(userId, orgId, projectId);
    const row = await this.repository.findOne({ where: { id, projectId } });
    if (!row) throw appError('DISC_NOT_FOUND');
    return this.view(row, orgId, project);
  }

  /** By id alone, for an agent that only has the id. Access is checked on the row's project. */
  async findById(userId: string, id: string) {
    const row = await this.repository.findOne({ where: { id } });
    if (!row) throw appError('DISC_NOT_FOUND');
    const project = await this.projectAccessService.assertProjectAccess(userId, row.projectId);
    return this.view(row, project.organizationId, project);
  }

  async create(userId: string, orgId: string, projectId: string, dto: CreateDiscussionDto) {
    const project = await this.projectsService.findOne(userId, orgId, projectId);
    const title = this.title(dto.title);
    const blocks = dto.blocks;
    this.check(() => assertBlocks(blocks));
    const before = dto.follows
      ? await this.repository.findOne({ where: { id: dto.follows, projectId }, select: ['id', 'threadId', 'taskIds', 'systemId'] })
      : null;
    if (dto.follows && !before) throw appError('DISC_NOT_FOUND');
    const row = await this.repository.save(
      this.repository.create({
        projectId,
        title,
        blocks: blocks as ProjectDiscussion['blocks'],
        threadId: before && (before.threadId ?? before.id),
        taskIds: dto.goal_ids ? await this.goals(projectId, dto.goal_ids) : (before?.taskIds ?? []),
        systemId: dto.system ? await this.system(projectId, dto.system) : (before?.systemId ?? null),
        revision: 1,
        answers: {},
        state: 'open',
        createdById: userId,
      }),
    );
    return this.view(row, orgId, project);
  }

  /** A new revision keeps the answers; a stale base changes nothing. */
  async update(userId: string, orgId: string, projectId: string, id: string, dto: UpdateDiscussionDto) {
    const project = await this.projectsService.findOne(userId, orgId, projectId);
    const title = dto.title === undefined ? undefined : this.title(dto.title);
    const blocks = dto.blocks;
    if (blocks !== undefined) this.check(() => assertBlocks(blocks));
    const goals = dto.goal_ids === undefined ? undefined : await this.goals(projectId, dto.goal_ids);
    const systemId = dto.system ? await this.system(projectId, dto.system) : undefined;
    const row = await this.locked(projectId, id, (current) => {
      if (dto.base_revision !== current.revision) {
        throw appError(
          'DISC_STALE_REVISION',
          `This page changed since your last read and is now at revision ${current.revision}. Read it again and retry.`,
          { revision: current.revision },
        );
      }
      if (blocks !== undefined) {
        const next = blocks as ProjectDiscussion['blocks'];
        current.answers = carryAnswers(current.blocks, next, current.answers);
        current.blocks = next;
        if (current.state !== 'closed') current.state = stateOf(next, current.answers);
      }
      if (title !== undefined) current.title = title;
      if (goals !== undefined) current.taskIds = goals;
      if (systemId !== undefined) current.systemId = systemId;
      current.revision += 1;
    });
    return this.view(row, orgId, project);
  }

  async answer(userId: string, orgId: string, projectId: string, id: string, patch: unknown) {
    const project = await this.projectsService.findOne(userId, orgId, projectId);
    const row = await this.locked(projectId, id, (current) => {
      this.check(() => {
        current.answers = patchAnswers(current.blocks, current.answers, patch, current.revision);
      });
      if (current.state !== 'closed') current.state = stateOf(current.blocks, current.answers);
    });
    return this.view(row, orgId, project);
  }

  /** Row lock, so a new revision and a saved answer never overwrite each other. */
  private locked(projectId: string, id: string, change: (row: ProjectDiscussion) => void) {
    return this.dataSource.transaction(async (manager) => {
      const row = await manager.findOne(ProjectDiscussion, {
        where: { id, projectId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!row) throw appError('DISC_NOT_FOUND');
      change(row);
      return manager.save(row);
    });
  }

  private check(run: () => void) {
    try {
      run();
    } catch (err) {
      if (err instanceof BlockError) throw appError('DISC_INVALID', err.message);
      throw err;
    }
  }

  private title(value: string): string {
    const title = value.trim();
    if (!title) throw appError('DISC_INVALID', 'Give the page a title.');
    return title;
  }

  private async goals(projectId: string, ids: string[]): Promise<string[]> {
    const unique = [...new Set(ids)];
    if (!unique.length) return [];
    const found = unique.every((id) => UUID.test(id))
      ? await this.dataSource.getRepository(Task).count({ where: { id: In(unique), projectId } })
      : 0;
    if (found !== unique.length) throw appError('DISC_INVALID', 'goal_ids must be goals of this project.');
    return unique;
  }

  /** A system of the project, by id or by name. */
  private async system(projectId: string, value: string): Promise<string> {
    const all = await this.dataSource.getRepository(ProjectSystem).find({ where: { projectId } });
    const name = value.trim().toLowerCase();
    const matches = all.filter((s) => s.id === value || s.name.toLowerCase() === name);
    if (matches.length !== 1) {
      throw appError('DISC_INVALID', `No single system "${value}" in this project.`);
    }
    return matches[0].id;
  }

  /** Every page of the discussion, first to last. */
  private async pages(row: ProjectDiscussion) {
    const first = row.threadId ?? row.id;
    const pages = await this.repository.find({
      where: [{ id: first, projectId: row.projectId }, { threadId: first, projectId: row.projectId }],
      select: ['id', 'title', 'state', 'createdAt', 'updatedAt'],
      order: { createdAt: 'ASC', id: 'ASC' },
    });
    // ponytail: `changed` stays until another page follows; a read mark per page would clear it sooner.
    const last = pages[pages.length - 1];
    return pages.map(({ id, title, state, updatedAt }) => ({
      id,
      title,
      state,
      ...(id !== last.id && updatedAt > last.createdAt && { changed: true as const }),
    }));
  }

  private async view(row: ProjectDiscussion, orgId: string, project: Project) {
    const [goals, system, pages] = await Promise.all([
      row.taskIds.length
        ? this.dataSource.getRepository(Task).find({
            where: { id: In(row.taskIds), projectId: row.projectId },
            select: ['id', 'taskNumber', 'title'],
            order: { taskNumber: 'ASC' },
          })
        : [],
      row.systemId
        ? this.dataSource.getRepository(ProjectSystem).findOneBy({ id: row.systemId, projectId: row.projectId })
        : null,
      this.pages(row),
    ]);
    const source = {
      id: row.id,
      revision: row.revision,
      pages,
      project,
      system: system?.name,
      goals: goals.map((g) => ({ displayId: formatTaskDisplayId(project.acronym, g.taskNumber), title: g.title })),
    };
    return {
      id: row.id,
      organization_id: orgId,
      project_id: row.projectId,
      system_id: row.systemId,
      task_ids: row.taskIds,
      title: row.title,
      blocks: row.blocks,
      revision: row.revision,
      answers: row.answers,
      state: row.state,
      pages,
      updated_at: row.updatedAt,
      copy_text: copyText(row, source),
      summary: summarize(row),
    };
  }
}
