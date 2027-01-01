import { Injectable, Logger } from '@nestjs/common';
import { isUUID } from 'class-validator';
import { DataSource, EntityManager, In, IsNull } from 'typeorm';
import { formatTaskDisplayId } from '../common/utils/acronym.util';
import { appError } from '../errors/app-errors';
import { Project } from '../projects/project.entity';
import { canReadProject } from '../projects/project-access.service';
import { ProjectsService } from '../projects/projects.service';
import { QaRun } from '../qa-runs/qa-run.entity';
import { Task } from '../tasks/task.entity';
import { GoalLine } from './goal-line.entity';
import { DesignPageTask, GoalLinkRow, LinkKind } from './goal-link.entity';

export type RunResult = 'running' | 'failed' | 'passed' | 'blocked';

/** `waiting`: no person decided on the page as it is now. */
export type DesignReview = 'waiting' | 'approved' | 'changes';

export type GoalLink = {
  kind: LinkKind;
  refId: string;
  label: string;
  url: string;
  /** Workflows only, once one has run. */
  result?: RunResult;
  /** Design pages only. */
  review?: DesignReview;
};

type Target = { title: string; ownerId?: string; revision?: number };

/** The same reading of a run as the workflow library. */
export function runResult(active: boolean, branches: { status: string; verdict?: string }[]): RunResult {
  if (active) return 'running';
  const states = branches.map((b) =>
    b.verdict === 'matched' ? 'passed' : b.verdict === 'unexpected-pass' ? 'failed' : b.status);
  if (states.includes('failed')) return 'failed';
  return states.length && states.every((s) => s === 'passed') ? 'passed' : 'blocked';
}

/** The web pages of arc-todo-web/src/App.tsx. */
export function linkUrl(orgId: string, projectId: string, kind: GoalLink['kind'], refId: string, revision?: number): string {
  const base = `/organizations/${orgId}/projects/${projectId}`;
  switch (kind) {
    case 'workflow': return `${base}/workflows?workflow=${refId}`;
    case 'wireframe': return `${base}/wireframes/${refId}`;
    case 'diagram': return `${base}/diagrams/${refId}`;
    case 'video': return `${base}/videos/${refId}${revision ? `?revision=${revision}` : ''}`;
    case 'document': return `${base}/documentation/${refId}`;
    case 'discussion': return `/discuss/${refId}?org=${orgId}&project=${projectId}`;
    case 'design': return `${base}/design?page=${refId}`;
  }
}

/** A lesson video's id is `tutorial-<uuid>`, as in the web address. */
const TUTORIAL = 'tutorial-';

const TITLES = {
  wireframe: 'project_wireframes',
  diagram: 'project_diagrams',
  video: 'project_videos',
  discussion: 'project_discussions',
};

/** The linked thing inside the project, or null when it is gone. */
async function targetOf(db: EntityManager, projectId: string, kind: Exclude<LinkKind, 'design'>, refId: string): Promise<Target | null> {
  const one = async (sql: string, id: string): Promise<Target | null> => (await db.query(sql, [projectId, id]))[0] ?? null;
  if (kind === 'document') {
    return one(`SELECT product AS title, owner_id AS "ownerId" FROM documentation_editions
      WHERE project_id=$1 AND product=$2 ORDER BY revision DESC LIMIT 1`, refId);
  }
  const tutorial = kind === 'video' && refId.startsWith(TUTORIAL);
  const id = tutorial ? refId.slice(TUTORIAL.length) : refId;
  if (!isUUID(id)) return null;
  if (tutorial) {
    return one(`SELECT r.title, r.revision, t.owner_id AS "ownerId" FROM tutorials t
      JOIN tutorial_revisions r ON r.tutorial_id=t.id WHERE t.project_id=$1 AND t.id=$2
      ORDER BY r.revision DESC LIMIT 1`, id);
  }
  if (kind === 'workflow') {
    return one(`SELECT r.draft->>'journey' AS title FROM workflow_projects p
      JOIN workflows w ON w.id=p.workflow_id
      JOIN workflow_revisions r ON r.workflow_id=w.id AND r.revision=w.latest_revision
      WHERE p.project_id=$1 AND p.workflow_id=$2`, id);
  }
  return one(`SELECT title FROM ${TITLES[kind]} WHERE project_id=$1 AND id=$2`, id);
}

async function lastResult(db: EntityManager, projectId: string, workflowId: string): Promise<RunResult | undefined> {
  const [run] = await db.query(
    `SELECT active, state->'branches' AS branches FROM qa_runs
     WHERE project_id=$1 AND state->'revision'->>'workflowId'=$2 ORDER BY created_at DESC, id DESC LIMIT 1`,
    [projectId, workflowId],
  );
  return run && runResult(run.active, run.branches);
}

/**
 * The design pages of some goals, those to review first. A page can be in another project of the
 * organization; it is left out for a person who cannot open that project.
 */
export async function designsOf(db: EntityManager, userId: string, goalIds: string[]): Promise<(GoalLink & { goalId: string })[]> {
  const rows: { goalId: string; id: string; name: string; orgId: string; projectId: string; review: DesignReview }[] = await db.query(
    `SELECT t.task_id AS "goalId", p.id, p.name, home.organization_id AS "orgId", home.id AS "projectId",
       CASE WHEN p.review_status='none' OR p.version > COALESCE(p.reviewed_version, 0) THEN 'waiting'
            WHEN p.review_status='approved' THEN 'approved' ELSE 'changes' END AS review
     FROM project_design_page_tasks t
     JOIN tasks g ON g.id=t.task_id JOIN projects gp ON gp.id=g.project_id
     JOIN project_design_pages p ON p.id=t.page_id JOIN project_designs d ON d.id=p.design_id
     JOIN projects home ON home.id=d.project_id AND home.organization_id=gp.organization_id
     WHERE t.task_id=ANY($1::uuid[]) AND ${canReadProject('home.id', '$2')}
     ORDER BY p.updated_at DESC, p.id`,
    [goalIds, userId],
  );
  const links = rows.map(({ goalId, id, name, orgId, projectId, review }) => ({
    goalId, kind: 'design' as const, refId: id, label: name, url: linkUrl(orgId, projectId, 'design', id), review,
  }));
  return [...links.filter((link) => link.review === 'waiting'), ...links.filter((link) => link.review !== 'waiting')];
}

/** A goal and its steps: a step that was a card keeps its own links, notes and answers. */
export async function goalAndSteps(db: EntityManager, goalId: string): Promise<string[]> {
  const steps = await db.find(Task, { where: { parentTaskId: goalId }, select: { id: true } });
  return [goalId, ...steps.map((step) => step.id)];
}

/** Everything made for a goal and its steps. A link whose target was deleted is left out and removed. */
export async function linksOf(db: EntityManager, goal: Task, orgId: string, userId: string): Promise<GoalLink[]> {
  const { projectId } = goal;
  const ids = await goalAndSteps(db, goal.id);
  const rows: { kind: Exclude<LinkKind, 'design'>; refId: string; label: string }[] = [];
  for (const row of await db.find(GoalLinkRow, { where: { taskId: In(ids) }, order: { createdAt: 'ASC' } })) {
    if (!rows.some((r) => r.kind === row.kind && r.refId === row.refId)) rows.push(row);
  }
  // A discussion page names its goals itself. Of a discussion with several pages, the newest leads to the others.
  const pages: { id: string }[] = await db.query(
    `SELECT id FROM (
       SELECT DISTINCT ON (COALESCE(thread_id, id)) id, created_at FROM project_discussions
       WHERE project_id=$1 AND task_ids && $2::uuid[] ORDER BY COALESCE(thread_id, id), created_at DESC
     ) newest ORDER BY created_at`,
    [projectId, ids],
  );
  for (const page of pages) {
    if (!rows.some((r) => r.kind === 'discussion' && r.refId === page.id)) {
      rows.push({ kind: 'discussion', refId: page.id, label: '' });
    }
  }

  const links: GoalLink[] = [];
  // ponytail: one or two queries per link; batch by kind if a goal ever carries hundreds.
  for (const { kind, refId, label } of rows) {
    const target = await targetOf(db, projectId, kind, refId);
    if (!target) {
      await db.delete(GoalLinkRow, { taskId: In(ids), kind, refId });
      continue;
    }
    const result = kind === 'workflow' ? await lastResult(db, projectId, refId) : undefined;
    links.push({
      kind,
      refId,
      label: label || target.title,
      url: linkUrl(orgId, projectId, kind, refId, target.revision),
      ...(result && { result }),
    });
  }

  for (const { goalId: _goal, ...link } of await designsOf(db, userId, ids)) {
    if (!links.some((made) => made.kind === 'design' && made.refId === link.refId)) links.push(link);
  }
  return links;
}

/** A run started for a goal writes to its line once every run of that start has passed. */
export async function writeRunProof(tx: EntityManager, run: QaRun): Promise<void> {
  const goal = run.state.goalLine;
  if (!goal || run.active) return;
  const { projectId, userId, requestId } = run;
  // Two runs that end together must not both see the other one still running.
  await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`goal-proof:${projectId}:${requestId}`]);
  const runs = await tx.findBy(QaRun, { projectId, userId, requestId });
  if (!runs.every((r) => runResult(r.active, r.state.branches) === 'passed')) return;
  const project = await tx.findOneByOrFail(Project, { id: projectId });
  const names = [...new Set(runs.map((r) => r.state.revision?.draft.journey ?? 'assisted run'))];
  await tx.update(GoalLine, { id: goal.lineId, taskId: goal.goalId }, {
    done: true,
    proof: {
      text: `Passed: ${names.join(', ')}`,
      url: `/organizations/${project.organizationId}/projects/${projectId}/workflows?view=live&run=${run.id}`,
      by: 'Workflow run',
    },
  });
}

/** Links the workflows of new runs to a goal. Returns why it failed; the runs stay. */
export async function linkRuns(
  db: DataSource,
  projectId: string,
  runIds: string[],
  goalId: unknown,
  lineId: unknown,
): Promise<string | undefined> {
  try {
    return await db.transaction(async (tx) => {
      if (!isUUID(goalId) || !(await tx.existsBy(Task, { id: goalId as string, projectId, parentTaskId: IsNull() }))) {
        return 'That goal is not in this project.';
      }
      const taskId = goalId as string;
      const line = isUUID(lineId) && (await tx.existsBy(GoalLine, { id: lineId as string, taskId }))
        ? (lineId as string)
        : undefined;
      const runs = await tx.find(QaRun, { where: { id: In(runIds), projectId }, lock: { mode: 'pessimistic_write' } });
      for (const run of runs) {
        const refId = run.state.revision?.workflowId;
        if (refId) {
          await tx.createQueryBuilder().insert().into(GoalLinkRow)
            .values({ taskId, kind: 'workflow', refId }).orIgnore().execute();
        }
        if (line) {
          run.state.goalLine = { goalId: taskId, lineId: line };
          await tx.save(run);
        }
      }
      for (const run of runs) await writeRunProof(tx, run);
      return lineId !== undefined && !line ? 'That line is not part of this goal.' : undefined;
    });
  } catch (error) {
    new Logger('GoalLinks').error(`Linking runs to goal ${String(goalId)} failed`, (error as Error).stack);
    return 'The goal link could not be saved.';
  }
}

@Injectable()
export class GoalLinksService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly projects: ProjectsService,
  ) {}

  async add(userId: string, orgId: string, projectId: string, goalId: string, kind: LinkKind, refId: string, label = '') {
    const goal = await this.goal(userId, orgId, projectId, goalId);
    const manager = this.dataSource.manager;
    if (kind === 'design') {
      if (!(await this.canLinkDesign(userId, orgId, refId))) throw appError('GOAL_LINK_OTHER_PROJECT');
      await manager.upsert(DesignPageTask, { pageId: refId, taskId: goal.id }, ['pageId', 'taskId']);
    } else {
      const target = await targetOf(manager, projectId, kind, refId);
      // Lesson videos and manuals are private to their author.
      if (!target || (target.ownerId && target.ownerId !== userId)) throw appError('GOAL_LINK_OTHER_PROJECT');
      await manager.upsert(GoalLinkRow, { taskId: goal.id, kind, refId, label }, ['taskId', 'kind', 'refId']);
    }
    return { items: await linksOf(manager, goal, orgId, userId) };
  }

  async remove(userId: string, orgId: string, projectId: string, goalId: string, kind: LinkKind, refId: string): Promise<void> {
    const goal = await this.goal(userId, orgId, projectId, goalId);
    const ids = await goalAndSteps(this.dataSource.manager, goal.id);
    if (kind === 'design') {
      if (isUUID(refId)) await this.dataSource.manager.delete(DesignPageTask, { pageId: refId, taskId: In(ids) });
      return;
    }
    await this.dataSource.manager.delete(GoalLinkRow, { taskId: In(ids), kind, refId });
    if (kind === 'discussion') {
      await this.dataSource.query(
        `UPDATE project_discussions SET task_ids=ARRAY(SELECT unnest(task_ids) EXCEPT SELECT unnest($1::uuid[])) WHERE project_id=$2
         AND COALESCE(thread_id, id) = (SELECT COALESCE(thread_id, id) FROM project_discussions WHERE project_id=$2 AND id::text=$3)`,
        [ids, projectId, refId],
      );
    }
  }

  /** The goals one drawing, page or video works for. */
  async goalsOf(userId: string, orgId: string, projectId: string, kind: LinkKind, refId: string) {
    const project = await this.projects.findOne(userId, orgId, projectId);
    let rows: { id: string }[];
    if (kind === 'design') {
      rows = await this.dataSource.query(
        'SELECT task_id AS id FROM project_design_page_tasks WHERE page_id::text=$1', [refId]);
    } else {
      rows = (await this.dataSource.manager.findBy(GoalLinkRow, { kind, refId })).map((r) => ({ id: r.taskId }));
      if (kind === 'discussion') {
        rows.push(...(await this.dataSource.query(
          'SELECT unnest(task_ids) AS id FROM project_discussions WHERE project_id=$1 AND id::text=$2',
          [projectId, refId])));
      }
    }
    // What a step was made for, its module shows.
    const named = rows.length ? await this.dataSource.manager.findBy(Task, { id: In(rows.map((r) => r.id)), projectId }) : [];
    const goals = named.length
      ? await this.dataSource.manager.find(Task, {
          where: { id: In(named.map((task) => task.parentTaskId ?? task.id)), projectId, parentTaskId: IsNull() },
          order: { taskNumber: 'ASC' },
        })
      : [];
    return {
      items: goals.map((g) => ({ id: g.id, displayId: formatTaskDisplayId(project.acronym, g.taskNumber), title: g.title })),
    };
  }

  private async canLinkDesign(userId: string, orgId: string, pageId: string): Promise<boolean> {
    if (!isUUID(pageId)) return false;
    const found = await this.dataSource.query(
      `SELECT 1 FROM project_design_pages p JOIN project_designs d ON d.id=p.design_id
       JOIN projects home ON home.id=d.project_id
       WHERE p.id=$1 AND p.kind<>'components' AND home.organization_id=$2 AND ${canReadProject('home.id', '$3')}`,
      [pageId, orgId, userId],
    );
    return found.length > 0;
  }

  private async goal(userId: string, orgId: string, projectId: string, goalId: string): Promise<Task> {
    await this.projects.findOne(userId, orgId, projectId);
    const goal = await this.dataSource.manager.findOneBy(Task, { id: goalId, projectId, parentTaskId: IsNull() });
    if (!goal) throw appError('GOAL_NOT_FOUND');
    return goal;
  }
}
