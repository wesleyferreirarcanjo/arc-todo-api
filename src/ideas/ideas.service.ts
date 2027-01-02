import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { isUUID } from 'class-validator';
import { randomUUID } from 'node:crypto';
import { DataSource, EntityManager, In } from 'typeorm';
import { formatTaskDisplayId } from '../common/utils/acronym.util';
import {
  assertBlocks,
  Block,
  BlockError,
  carryAnswers,
  stateOf,
  summarize,
} from '../discussions/discussion-blocks.util';
import { ProjectDiscussion } from '../discussions/discussion.entity';
import { appError } from '../errors/app-errors';
import { linkUrl } from '../goals/goal-links.service';
import { GoalsEventsService } from '../goals/goals-events.service';
import { canReadProject } from '../projects/project-access.service';
import { Task } from '../tasks/task.entity';
import { CreateIdeaDto, FindingDto, IdeaTurnDto, UpdateIdeaDto } from './dto/idea.dto';
import { Finding, ProjectIdea, ProjectIdeaLink, ProjectIdeaTurn } from './idea.entity';

/** Who writes. Without `person` it is an AI, named by the body's `agent`. */
export interface Writer { id: string; username: string; person: boolean }

interface ReadableProject { id: string; organizationId: string; name: string; acronym: string }

const DRAWINGS = ['sketch', 'flow', 'lanes', 'picture'];
const TURNS_PER_ROLE = 3;
const MAX_FINDINGS = 50;

/** Removed by `remove`, replaced by id, added without id. */
function mergeFindings(current: Finding[], given?: FindingDto[], remove?: string[]): Finding[] {
  const next = current.filter((f) => !remove?.includes(f.id));
  for (const { id, text, source_label, source_url } of given ?? []) {
    const finding = { id: id ?? randomUUID(), text, source_label: source_label ?? null, source_url: webAddress(source_url) };
    const at = next.findIndex((f) => f.id === finding.id);
    if (at >= 0) next[at] = finding;
    else if (id) throw appError('IDEA_INVALID', `This idea has no finding "${id}".`);
    else next.push(finding);
  }
  if (next.length > MAX_FINDINGS) throw appError('IDEA_INVALID', `An idea holds at most ${MAX_FINDINGS} findings.`);
  return next;
}

function webAddress(value?: string): string | null {
  if (!value) return null;
  let url: URL | null = null;
  try {
    url = new URL(value);
  } catch {
    // Refused below.
  }
  if (url?.protocol !== 'http:' && url?.protocol !== 'https:') {
    throw appError('IDEA_INVALID', 'source_url must be a web address that starts with http:// or https://.');
  }
  // The parsed form: `https:page` would otherwise open as a path of our own site.
  return url.href;
}

const whenIds = (value: unknown): string[] =>
  value && typeof value === 'object'
    ? Object.entries(value).flatMap(([key, child]) => (key === 'when' ? Object.keys(child as object) : whenIds(child)))
    : [];

/** The drawing, the questions it follows and the questions whose options have a picture. */
function cardBlocks(blocks: Block[]): Block[] {
  const drawing = blocks.find((b) => DRAWINGS.includes(b.kind));
  const followed = new Set(whenIds(drawing));
  return blocks.filter(
    (b) => b === drawing || followed.has(b.id) || b.options?.some((o) => o.html || o.design_page_id),
  );
}

@Injectable()
export class IdeasService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly events: GoalsEventsService,
  ) {}

  /** Open ideas of every project the person can read, or of one. */
  findEverywhere(userId: string, projectId?: string) {
    return this.list(userId, projectId);
  }

  findAll(userId: string, orgId: string, projectId: string) {
    return this.list(userId, projectId, orgId);
  }

  findById(userId: string, id: string) {
    return this.dataSource.transaction(async (manager) => {
      const idea = await this.idea(manager, { id });
      const project = await this.project(manager, userId, idea.projectId);
      return this.view(manager, userId, project, idea);
    });
  }

  findOne(userId: string, orgId: string, projectId: string, id: string) {
    return this.dataSource.transaction(async (manager) => {
      const project = await this.project(manager, userId, projectId, orgId);
      return this.view(manager, userId, project, await this.idea(manager, { id, projectId }));
    });
  }

  async create(writer: Writer, orgId: string, projectId: string, dto: CreateIdeaDto) {
    const made = await this.dataSource.transaction(async (manager) => {
      const project = await this.project(manager, writer.id, projectId, orgId);
      const idea = manager.create(ProjectIdea, {
        projectId,
        title: dto.title,
        summary: dto.summary ?? '',
        points: { for: dto.points?.for ?? [], against: dto.points?.against ?? [], open: dto.points?.open ?? [] },
        findings: mergeFindings([], dto.findings?.map(({ id: _, ...finding }) => finding)),
        state: 'open',
        revision: 1,
        createdById: writer.id,
        ...this.working(writer, dto.agent),
      });
      await this.writePage(manager, idea, dto.blocks?.length ? dto.blocks : undefined, writer.id);
      await manager.save(idea);
      if (dto.text) await this.addTurn(manager, idea.id, writer, { ...dto, text: dto.text });
      return this.view(manager, writer.id, project, idea);
    });
    this.events.idea(projectId, made.id);
    return made;
  }

  /** Only on the revision that was read; a stale base changes nothing. */
  async update(writer: Writer, orgId: string, projectId: string, id: string, dto: UpdateIdeaDto) {
    const saved = await this.dataSource.transaction(async (manager) => {
      const project = await this.project(manager, writer.id, projectId, orgId);
      const idea = await this.idea(manager, { id, projectId }, true);
      if (idea.state !== 'open') throw appError('IDEA_NOT_OPEN');
      if (dto.base_revision !== idea.revision) {
        throw appError(
          'IDEA_STALE_REVISION',
          `This idea changed since your last read and is now at revision ${idea.revision}. Read it again and retry.`,
          { revision: idea.revision },
        );
      }
      const renamed = !!dto.title && dto.title !== idea.title;
      idea.title = dto.title ?? idea.title;
      idea.summary = dto.summary ?? idea.summary;
      idea.points = {
        for: dto.points?.for ?? idea.points.for,
        against: dto.points?.against ?? idea.points.against,
        open: dto.points?.open ?? idea.points.open,
      };
      idea.findings = mergeFindings(idea.findings, dto.findings, dto.remove_findings);
      Object.assign(idea, this.working(writer, dto.agent));
      idea.revision += 1;
      if (renamed || dto.blocks) await this.writePage(manager, idea, dto.blocks, writer.id);
      await manager.save(idea);
      return this.view(manager, writer.id, project, idea);
    });
    this.events.idea(projectId, id);
    return saved;
  }

  async turn(writer: Writer, orgId: string, projectId: string, id: string, dto: IdeaTurnDto) {
    const saved = await this.dataSource.transaction(async (manager) => {
      const project = await this.project(manager, writer.id, projectId, orgId);
      const idea = await this.idea(manager, { id, projectId }, true);
      await this.addTurn(manager, id, writer, dto);
      await manager.update(ProjectIdea, id, { updatedAt: new Date(), ...this.working(writer, dto.agent) });
      return this.view(manager, writer.id, project, await manager.findOneByOrFail(ProjectIdea, { id: idea.id }));
    });
    this.events.idea(projectId, id);
    return saved;
  }

  private working(writer: Writer, agent?: string) {
    return writer.person ? {} : { workingAgent: agent || 'AI', workingAt: new Date() };
  }

  /** The caller holds the idea's row lock, so two turns are counted one after the other. */
  private async addTurn(manager: EntityManager, ideaId: string, writer: Writer, dto: IdeaTurnDto) {
    const role = writer.person ? null : (dto.role ?? 'builds');
    if (role) {
      const [{ count }] = await manager.query(
        `SELECT count(*)::int AS count FROM project_idea_turns WHERE idea_id=$1 AND role=$2 AND created_at > COALESCE(
           (SELECT max(created_at) FROM project_idea_turns WHERE idea_id=$1 AND author_kind='person'), '-infinity')`,
        [ideaId, role],
      );
      if (count >= TURNS_PER_ROLE) throw appError('IDEA_TALK_FULL');
    }
    await manager.insert(ProjectIdeaTurn, {
      ideaId,
      authorKind: writer.person ? 'person' : 'ai',
      authorName: writer.person ? writer.username : dto.agent || 'AI',
      role,
      text: dto.text,
    });
  }

  /**
   * The only writer of an idea's page: makes it for a new idea, else renames it and replaces its blocks.
   * The caller holds the idea's row lock; the page's row is locked here, after it.
   */
  private async writePage(manager: EntityManager, idea: ProjectIdea, blocks: unknown[] | undefined, userId: string) {
    if (blocks) {
      try {
        assertBlocks(blocks);
      } catch (error) {
        if (error instanceof BlockError) throw appError('IDEA_INVALID', error.message);
        throw error;
      }
    }
    const next = blocks as Block[] | undefined;
    if (!idea.discussionId) {
      const page = await manager.save(
        manager.create(ProjectDiscussion, {
          projectId: idea.projectId,
          title: idea.title,
          blocks: next ?? [],
          taskIds: [],
          revision: 1,
          answers: {},
          state: 'open',
          createdById: userId,
        }),
      );
      idea.discussionId = page.id;
      return;
    }
    const page = await manager.findOneOrFail(ProjectDiscussion, {
      where: { id: idea.discussionId },
      lock: { mode: 'pessimistic_write' },
    });
    page.title = idea.title;
    if (next) {
      page.answers = carryAnswers(page.blocks, next, page.answers);
      page.blocks = next;
      if (page.state !== 'closed') page.state = stateOf(next, page.answers);
      page.revision += 1;
    }
    await manager.save(page);
  }

  /** A project the person cannot open answers like one that is not there. */
  private async project(manager: EntityManager, userId: string, projectId: string, orgId?: string): Promise<ReadableProject> {
    const [project] = isUUID(projectId) ? await this.projects(manager, userId, projectId) : [];
    if (!project || (orgId !== undefined && project.organizationId !== orgId)) throw appError('IDEA_NOT_FOUND');
    return project;
  }

  private projects(manager: EntityManager, userId: string, projectId?: string): Promise<ReadableProject[]> {
    return manager.query(
      `SELECT p.id, p.name, p.acronym, p.organization_id AS "organizationId" FROM projects p
       WHERE ${canReadProject('p.id', '$1')}${projectId ? ' AND p.id=$2' : ''}`,
      projectId ? [userId, projectId] : [userId],
    );
  }

  /** A deleted idea is gone for every reader. */
  private async idea(manager: EntityManager, where: { id: string; projectId?: string }, lock = false): Promise<ProjectIdea> {
    const idea = await manager.findOne(ProjectIdea, { where, ...(lock && { lock: { mode: 'pessimistic_write' as const } }) });
    if (!idea || idea.state === 'deleted') throw appError('IDEA_NOT_FOUND');
    return idea;
  }

  private list(userId: string, projectId?: string, orgId?: string) {
    return this.dataSource.transaction(async (manager) => {
      const projects = projectId === undefined
        ? await this.projects(manager, userId)
        : [await this.project(manager, userId, projectId, orgId)];
      const ideas = await manager.find(ProjectIdea, {
        where: { projectId: In(projects.map((p) => p.id)), state: 'open' },
        order: { updatedAt: 'DESC' },
      });
      const pages = new Map(
        (await manager.findBy(ProjectDiscussion, { id: In(ideas.map((i) => i.discussionId)) })).map((p) => [p.id, p]),
      );
      const byId = new Map(projects.map((p) => [p.id, p]));
      return { items: ideas.map((idea) => this.card(byId.get(idea.projectId)!, idea, pages.get(idea.discussionId)!)) };
    });
  }

  private card(project: ReadableProject, idea: ProjectIdea, page: ProjectDiscussion) {
    return {
      id: idea.id,
      organization_id: project.organizationId,
      project_id: idea.projectId,
      project_name: project.name,
      title: idea.title,
      summary: idea.summary,
      state: idea.state,
      revision: idea.revision,
      counts: {
        for: idea.points.for.length,
        against: idea.points.against.length,
        open: idea.points.open.length,
        sources: idea.findings.filter((f) => f.source_url).length,
        questions: summarize(page).open.length,
      },
      page: { id: page.id, blocks: cardBlocks(page.blocks), answers: page.answers },
      working_agent: idea.workingAgent,
      working_at: idea.workingAt,
      created_at: idea.createdAt,
      updated_at: idea.updatedAt,
    };
  }

  private async view(manager: EntityManager, userId: string, project: ReadableProject, idea: ProjectIdea) {
    const page = await manager.findOneByOrFail(ProjectDiscussion, { id: idea.discussionId });
    const turns = await manager.find(ProjectIdeaTurn, { where: { ideaId: idea.id }, order: { createdAt: 'ASC' } });
    const originals = await manager.find(ProjectIdea, { where: { combinedIntoId: idea.id }, order: { createdAt: 'ASC' } });
    const goal = idea.goalId ? await manager.findOneBy(Task, { id: idea.goalId }) : null;
    const card = this.card(project, idea, page);
    return {
      ...card,
      points: idea.points,
      findings: idea.findings.map((f) => ({ ...f, guess: !f.source_url })),
      turns: turns.map((t) => ({
        id: t.id,
        author_kind: t.authorKind,
        author_name: t.authorName,
        role: t.role,
        text: t.text,
        created_at: t.createdAt,
      })),
      links: await this.links(manager, userId, project, idea.id),
      originals: originals.map(({ id, title, summary }) => ({ id, title, summary })),
      combined_into_id: idea.combinedIntoId,
      goal: goal && { id: goal.id, display_id: formatTaskDisplayId(project.acronym, goal.taskNumber) },
      page: {
        id: page.id,
        revision: page.revision,
        state: page.state,
        blocks: page.blocks,
        answers: page.answers,
        summary: summarize(page),
      },
    };
  }

  /** A link whose target is gone, or in a project the person cannot open, is left out. */
  private async links(manager: EntityManager, userId: string, project: ReadableProject, ideaId: string) {
    const out: { kind: ProjectIdeaLink['kind']; ref_id: string; title: string; url: string }[] = [];
    // ponytail: one query per link; batch by kind if an idea ever carries hundreds.
    for (const { kind, refId } of await manager.findBy(ProjectIdeaLink, { ideaId })) {
      const [target]: { title: string; projectId: string }[] =
        kind === 'design'
          ? await manager.query(
              `SELECT p.name AS title, home.id AS "projectId" FROM project_design_pages p
               JOIN project_designs d ON d.id=p.design_id JOIN projects home ON home.id=d.project_id
               WHERE p.id::text=$1 AND home.organization_id=$2 AND ${canReadProject('home.id', '$3')}`,
              [refId, project.organizationId, userId],
            )
          : await manager.query(
              `SELECT title, project_id AS "projectId" FROM ${kind === 'discussion' ? 'project_discussions' : 'project_wireframes'}
               WHERE id::text=$1 AND project_id=$2`,
              [refId, project.id],
            );
      if (target) {
        out.push({ kind, ref_id: refId, title: target.title, url: linkUrl(project.organizationId, target.projectId, kind, refId) });
      }
    }
    return out;
  }
}
