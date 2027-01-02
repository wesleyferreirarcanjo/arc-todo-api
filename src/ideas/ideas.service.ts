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
import { SaveGoalDto } from '../goals/dto/goal.dto';
import { ProjectDiscussion } from '../discussions/discussion.entity';
import { appError } from '../errors/app-errors';
import { linkUrl } from '../goals/goal-links.service';
import { GoalsEventsService } from '../goals/goals-events.service';
import { GoalsService } from '../goals/goals.service';
import { Project } from '../projects/project.entity';
import { canReadProject } from '../projects/project-access.service';
import { Task } from '../tasks/task.entity';
import { CombineIdeasDto, CreateIdeaDto, FindingDto, IdeaTurnDto, TalkTextDto, UpdateIdeaDto } from './dto/idea.dto';
import { Finding, ProjectIdea, ProjectIdeaLink, ProjectIdeaTurn } from './idea.entity';
import { talkText } from './talk-text.util';

/** Who writes. Without `person` it is an AI, named by the body's `agent`. */
export interface Writer { id: string; username: string; person: boolean }

interface ReadableProject { id: string; organizationId: string; name: string; acronym: string }

const DRAWINGS = ['sketch', 'flow', 'lanes', 'picture'];
const TURNS_PER_ROLE = 3;
const MAX_FINDINGS = 50;
const MAX_POINTS = 20;
const MAX_SUMMARY = 2000;

/** The name under which an AI writes. A person's write has none. */
const agentOf = (writer: Writer, agent?: string) => (writer.person ? null : agent || 'AI');

/** Removed by `remove`, replaced by id, added without id. */
function mergeFindings(current: Finding[], given?: FindingDto[], remove?: string[], agent: string | null = null): Finding[] {
  const next = current.filter((f) => !remove?.includes(f.id));
  for (const { id, text, source_label, source_url } of given ?? []) {
    const finding = { id: id ?? randomUUID(), text, source_label: source_label ?? null, source_url: webAddress(source_url), agent };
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

/** What the person decided and what was found, as the limits of the goal. */
function goalLimits(idea: ProjectIdea, page: ProjectDiscussion): string[] {
  return [
    ...summarize(page).answers.map((a) => `Decided: ${a.question} ${a.answer}`),
    ...idea.points.for.map((point) => `Speaks for it: ${point}`),
    ...idea.points.against.map((point) => `Speaks against it: ${point}`),
    ...idea.points.open.map((point) => `Still open: ${point}`),
    ...idea.findings.map((f) => (f.source_url ? `Found: ${f.text} (${f.source_url})` : `Guess, no source: ${f.text}`)),
  ];
}

const whenIds = (value: unknown): string[] =>
  value && typeof value === 'object'
    ? Object.entries(value).flatMap(([key, child]) => (key === 'when' ? Object.keys(child as object) : whenIds(child)))
    : [];

/**
 * The drawings that can be the one shown (the first visible one, so up to the first without `when`),
 * the questions whose options have a picture, the one answered last (it decides which drawing shows),
 * and every question that decides whether those show.
 */
function cardBlocks(blocks: Block[], answers: ProjectDiscussion['answers']): Block[] {
  const at = (b: Block) => answers[b.id]?.at ?? '';
  const newest = blocks.filter((b) => b.options && at(b)).sort((a, b) => at(b).localeCompare(at(a))).slice(0, 1);
  const drawings = blocks.filter((b) => DRAWINGS.includes(b.kind));
  const always = drawings.findIndex((b) => !b.when);
  const needed = new Set([
    ...(always < 0 ? drawings : drawings.slice(0, always + 1)),
    ...blocks.filter((b) => b.options?.some((o) => o.html || o.design_page_id)),
    ...newest,
  ]);
  const byId = new Map(blocks.map((b) => [b.id, b]));
  // A Set also walks what is added on the way, so questions of questions come too.
  for (const block of needed) {
    for (const id of whenIds(block)) if (byId.has(id)) needed.add(byId.get(id)!);
  }
  return blocks.filter((b) => needed.has(b));
}

@Injectable()
export class IdeasService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly events: GoalsEventsService,
    private readonly goals: GoalsService,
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
        findings: mergeFindings([], dto.findings?.map(({ id: _, ...finding }) => finding), [], agentOf(writer, dto.agent)),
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
      const idea = await this.openIdea(manager, id, projectId);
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
      idea.findings = mergeFindings(idea.findings, dto.findings, dto.remove_findings, agentOf(writer, dto.agent));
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
      const idea = await this.openIdea(manager, id, projectId);
      await this.addTurn(manager, id, writer, dto);
      await manager.update(ProjectIdea, id, { updatedAt: new Date(), ...this.working(writer, dto.agent) });
      return this.view(manager, writer.id, project, await manager.findOneByOrFail(ProjectIdea, { id: idea.id }));
    });
    this.events.idea(projectId, id);
    return saved;
  }

  /** One goal per idea: the row lock makes a second request wait and answer with the first one's goal. */
  async goal(writer: Writer, orgId: string, projectId: string, id: string) {
    const made = await this.dataSource.transaction(async (manager) => {
      const readable = await this.project(manager, writer.id, projectId, orgId);
      const idea = await this.idea(manager, { id, projectId }, true);
      let written: Awaited<ReturnType<GoalsService['write']>> | undefined;
      if (!idea.goalId) {
        if (idea.state !== 'open') throw appError('IDEA_NOT_OPEN');
        const page = await manager.findOneByOrFail(ProjectDiscussion, { id: idea.discussionId });
        written = await this.goals.write(manager, writer.id, orgId, projectId, [{
          title: idea.title,
          objective: idea.summary,
          stage: 'backlog',
          addedBy: 'person',
          limits: goalLimits(idea, page),
        } satisfies SaveGoalDto]);
        idea.goalId = written.saved[0].id;
        idea.state = 'goal';
        await manager.save(idea);
        await this.linkGoal(manager, idea, orgId);
      }
      const view = await this.view(manager, writer.id, readable, idea);
      // The goal was deleted since; the idea cannot make another one.
      if (!view.goal) throw appError('IDEA_NOT_OPEN');
      return { written, body: { goal: view.goal, idea: view } };
    });
    if (made.written) {
      const project = await this.dataSource.manager.findOneByOrFail(Project, { id: projectId });
      await this.goals.afterWrite(writer.id, orgId, project, made.written);
      this.events.idea(projectId, id);
    }
    return made.body;
  }

  /** The idea's own page, and its linked pages, wireframes and designs, now work for the goal. */
  private async linkGoal(manager: EntityManager, idea: ProjectIdea, orgId: string) {
    const links = await manager.findBy(ProjectIdeaLink, { ideaId: idea.id });
    const of = (kind: ProjectIdeaLink['kind']) => links.filter((l) => l.kind === kind).map((l) => l.refId);
    // One page of a discussion is enough: the goal finds the others by their thread.
    await manager.query(
      `UPDATE project_discussions SET task_ids=array_append(task_ids, $1::uuid)
       WHERE project_id=$2 AND id::text=ANY($3::text[]) AND NOT task_ids @> ARRAY[$1::uuid]`,
      [idea.goalId, idea.projectId, [idea.discussionId, ...of('discussion')]],
    );
    // A target that is gone, or moved out of reach, is skipped.
    await manager.query(
      `INSERT INTO goal_links(task_id, kind, ref_id) SELECT $1::uuid, 'wireframe', id::text FROM project_wireframes
       WHERE project_id=$2 AND id::text=ANY($3::text[]) ON CONFLICT DO NOTHING`,
      [idea.goalId, idea.projectId, of('wireframe')],
    );
    await manager.query(
      `INSERT INTO project_design_page_tasks(page_id, task_id) SELECT p.id, $1::uuid FROM project_design_pages p
       JOIN project_designs d ON d.id=p.design_id JOIN projects home ON home.id=d.project_id
       WHERE home.organization_id=$2 AND p.id::text=ANY($3::text[]) ON CONFLICT DO NOTHING`,
      [idea.goalId, orgId, of('design')],
    );
  }

  /** On a deleted idea only the reason changes. */
  async remove(writer: Writer, orgId: string, projectId: string, id: string, reason?: string) {
    await this.dataSource.transaction(async (manager) => {
      await this.project(manager, writer.id, projectId, orgId);
      const idea = await this.idea(manager, { id, projectId }, true, true);
      if (idea.state !== 'open' && idea.state !== 'deleted') throw appError('IDEA_NOT_OPEN');
      idea.state = 'deleted';
      idea.deleteReason = reason ?? idea.deleteReason;
      await manager.save(idea);
    });
    this.events.idea(projectId, id);
  }

  async restore(writer: Writer, orgId: string, projectId: string, id: string) {
    const restored = await this.dataSource.transaction(async (manager) => {
      const project = await this.project(manager, writer.id, projectId, orgId);
      const idea = await this.idea(manager, { id, projectId }, true, true);
      if (idea.state !== 'deleted') throw appError('IDEA_INVALID', 'This idea is not deleted.');
      idea.state = 'open';
      idea.deleteReason = null;
      await manager.save(idea);
      return this.view(manager, writer.id, project, idea);
    });
    this.events.idea(projectId, id);
    return restored;
  }

  /** What the AIs must not suggest again: only title and reason. */
  refused(userId: string, orgId: string, projectId: string) {
    return this.dataSource.transaction(async (manager) => {
      await this.project(manager, userId, projectId, orgId);
      const ideas = await manager.find(ProjectIdea, { where: { projectId, state: 'deleted' }, order: { updatedAt: 'DESC' } });
      return { items: ideas.map((idea) => ({ title: idea.title, reason: idea.deleteReason })) };
    });
  }

  talkText(userId: string, orgId: string, projectId: string, dto: TalkTextDto) {
    return this.dataSource.transaction(async (manager) => {
      const { acronym } = await this.project(manager, userId, projectId, orgId);
      const idea = dto.idea_id ? await this.idea(manager, { id: dto.idea_id, projectId }) : undefined;
      return { text: talkText({ project: acronym, tool: dto.tool, theme: dto.theme, idea, goOn: dto.go_on }) };
    });
  }

  /** A new idea from the first one's page and everything the others add. The originals stay readable. */
  async combine(writer: Writer, orgId: string, projectId: string, dto: CombineIdeasDto) {
    const ids = dto.idea_ids;
    if (ids.length < 2 || new Set(ids).size !== ids.length) {
      throw appError('IDEA_INVALID', 'Combine takes two or more different ideas.');
    }
    const made = await this.dataSource.transaction(async (manager) => {
      const project = await this.project(manager, writer.id, projectId, orgId);
      // Locked in id order, so two requests for the same ideas cannot wait for each other.
      for (const id of [...ids].sort()) await this.openIdea(manager, id, projectId);
      const found = new Map((await manager.findBy(ProjectIdea, { id: In(ids) })).map((i) => [i.id, i]));
      const originals = ids.map((id) => found.get(id)!);
      const merged = (list: 'for' | 'against' | 'open') => {
        const points = [...new Set(originals.flatMap((i) => i.points[list]))];
        if (points.length > MAX_POINTS) {
          throw appError('IDEA_INVALID', `Together these ideas have more than ${MAX_POINTS} points "${list}". Shorten one first.`);
        }
        return points;
      };
      const findings = new Map(originals.flatMap((i) => i.findings).map((f) => [JSON.stringify([f.text, f.source_url]), f]));
      const idea = manager.create(ProjectIdea, {
        projectId,
        title: dto.title,
        // ponytail: cut to the summary limit; each original keeps its whole text.
        summary: originals.map((i) => i.summary).filter(Boolean).join('\n\n').slice(0, MAX_SUMMARY),
        points: { for: merged('for'), against: merged('against'), open: merged('open') },
        findings: mergeFindings([], [...findings.values()].map((f) => ({
          text: f.text,
          source_label: f.source_label ?? undefined,
          source_url: f.source_url ?? undefined,
        }))).map((f, at) => ({ ...f, agent: [...findings.values()][at].agent ?? null })),
        state: 'open',
        revision: 1,
        createdById: writer.id,
        ...this.working(writer, dto.agent),
      });
      const first = await manager.findOneByOrFail(ProjectDiscussion, { id: originals[0].discussionId });
      await this.writePage(manager, idea, undefined, writer.id, first);
      await manager.save(idea);
      const links = await manager.findBy(ProjectIdeaLink, { ideaId: In(ids) });
      await manager.createQueryBuilder().insert().into(ProjectIdeaLink).values([
        ...links.map(({ kind, refId }) => ({ ideaId: idea.id, kind, refId })),
        ...originals.map((i) => ({ ideaId: idea.id, kind: 'discussion' as const, refId: i.discussionId })),
      ]).orIgnore().execute();
      await manager.update(ProjectIdea, { id: In(ids) }, { state: 'combined', combinedIntoId: idea.id });
      return this.view(manager, writer.id, project, idea);
    });
    for (const id of [made.id, ...ids]) this.events.idea(projectId, id);
    return made;
  }

  private working(writer: Writer, agent?: string) {
    return writer.person ? {} : { workingAgent: agentOf(writer, agent), workingAt: new Date() };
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
   * The only writer of an idea's page: makes it for a new idea (with `copy`, as a copy of that page),
   * else renames it and replaces its blocks.
   * The caller holds the idea's row lock; the page's row is locked here, after it.
   */
  private async writePage(
    manager: EntityManager,
    idea: ProjectIdea,
    blocks: unknown[] | undefined,
    userId: string,
    copy?: ProjectDiscussion,
  ) {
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
          blocks: copy?.blocks ?? next ?? [],
          taskIds: [],
          // The answers name the revision they were given on.
          revision: copy?.revision ?? 1,
          answers: copy?.answers ?? {},
          state: copy ? stateOf(copy.blocks, copy.answers) : 'open',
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

  /** Locked for a write. */
  private async openIdea(manager: EntityManager, id: string, projectId: string): Promise<ProjectIdea> {
    const idea = await this.idea(manager, { id, projectId }, true);
    if (idea.state !== 'open') throw appError('IDEA_NOT_OPEN');
    return idea;
  }

  /** A deleted idea is gone for every reader; only delete and restore ask for one. */
  private async idea(
    manager: EntityManager,
    where: { id: string; projectId?: string },
    lock = false,
    deleted = false,
  ): Promise<ProjectIdea> {
    const idea = await manager.findOne(ProjectIdea, { where, ...(lock && { lock: { mode: 'pessimistic_write' as const } }) });
    if (!idea || (idea.state === 'deleted' && !deleted)) throw appError('IDEA_NOT_FOUND');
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
      const waiting = new Set((await manager.query(
        `SELECT idea_id FROM (SELECT DISTINCT ON (idea_id) idea_id, author_kind FROM project_idea_turns
         WHERE idea_id=ANY($1::uuid[]) ORDER BY idea_id, created_at DESC) last WHERE author_kind='person'`,
        [ideas.map((i) => i.id)],
      )).map((row: { idea_id: string }) => row.idea_id));
      const byId = new Map(projects.map((p) => [p.id, p]));
      return {
        items: ideas.map((idea) => this.card(byId.get(idea.projectId)!, idea, pages.get(idea.discussionId)!, waiting.has(idea.id))),
      };
    });
  }

  /** `commentWaits`: a person wrote last, so the next AI run has something to answer. */
  private card(project: ReadableProject, idea: ProjectIdea, page: ProjectDiscussion, commentWaits: boolean) {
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
      comment_waits: commentWaits,
      page: { id: page.id, blocks: cardBlocks(page.blocks, page.answers), answers: page.answers },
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
    const card = this.card(project, idea, page, turns.at(-1)?.authorKind === 'person');
    return {
      ...card,
      points: idea.points,
      findings: idea.findings.map((f) => ({ ...f, agent: f.agent ?? null, guess: !f.source_url })),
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
