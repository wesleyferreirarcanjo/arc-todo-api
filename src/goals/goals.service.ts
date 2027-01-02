import { Injectable } from '@nestjs/common';
import { isUUID } from 'class-validator';
import { ArrayOverlap, DataSource, EntityManager, In, IsNull, Not, type SelectQueryBuilder } from 'typeorm';
import { formatTaskDisplayId, parseTaskDisplayId } from '../common/utils/acronym.util';
import { appError } from '../errors/app-errors';
import { toAnswer } from '../discussions/discussion-blocks.util';
import { ProjectDiscussion } from '../discussions/discussion.entity';
import { publishChange } from '../news/goal-change';
import { Project } from '../projects/project.entity';
import { ProjectAccessService } from '../projects/project-access.service';
import { ProjectsService } from '../projects/projects.service';
import { notifyFinished } from '../push/goal-finished';
import { PushService } from '../push/push.service';
import { QaQueueService } from '../qa-queue/qa-queue.service';
import { statusLeftQaTest } from '../qa-queue/qa-queue.util';
import { TaskComment } from '../tasks/task-comment.entity';
import { TaskEvidence } from '../tasks/task-evidence.entity';
import { Task } from '../tasks/task.entity';
import { TaskStatus } from '../tasks/task.enums';
import { TasksService } from '../tasks/tasks.service';
import { UserActivityAction } from '../user-activity/user-activity-action.enum';
import { UserActivityService } from '../user-activity/user-activity.service';
import { agentModelsOf } from './agent-models.service';
import { CreateSystemDto, ListGoalsQueryDto, SaveGoalDto, UpdateLineDto, UpdateSystemDto, type GoalKind } from './dto/goal.dto';
import { GoalBatch } from './goal-batch.entity';
import { ruleHolds } from './goal-hold';
import { isHeld } from './goal-jobs.util';
import { GoalLine } from './goal-line.entity';
import { designsOf, goalAndSteps, linksOf } from './goal-links.service';
import { waitsForDecision } from './waits-for-decision';
import { GoalNeed } from './goal-need.entity';
import { GoalNote } from './goal-note.entity';
import { GoalStage, statusOfStage } from './goal-stage.util';
import { GoalsEventsService } from './goals-events.service';
import { Attachments, Goal, GoalCard, NeedKind, toGoal, toGoalCard } from './goal-view.util';
import { assertOnGoals } from './on-goals';
import { ProjectSystem } from './project-system.entity';
import { SystemRule } from './system-rule.entity';

const MAX_ITEMS = 50;

export type GoalProjectSummary = {
  projectId: string;
  organizationId: string;
  name: string;
  acronym: string;
  color: string | null;
  blocks: { id: string; stage: GoalStage; need: NeedKind | null; kind: GoalKind }[];
  needs: GoalCard[];
  ready: number;
};

/** Narrows a task query to one kind. `goal` is every goal that is not a bug, with or without a kind. */
export function whereKind(query: SelectQueryBuilder<Task>, kind: GoalKind): void {
  query.andWhere('task.isBug = :bug', { bug: kind === 'bug' });
  if (kind !== 'goal' && kind !== 'bug') query.andWhere('task.goalKind = :kind', { kind });
}

/** A saved goal whose old status changed, for the side effects after the commit. */
export type Moved = { task: Task; previous: TaskStatus };

function groupBy<T>(rows: T[], key: (row: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const group = groups.get(key(row));
    if (group) group.push(row);
    else groups.set(key(row), [row]);
  }
  return groups;
}

/** Which of these rows have comments and pictures. */
export async function attachmentsOf(manager: EntityManager, ids: string[]): Promise<Attachments> {
  if (!ids.length) return { comments: new Set(), evidence: new Set() };
  const where = { taskId: In(ids) };
  const [comments, evidence] = await Promise.all([
    manager.find(TaskComment, { where, select: { id: true, taskId: true } }),
    manager.find(TaskEvidence, { where, select: { id: true, taskId: true } }),
  ]);
  return { comments: new Set(comments.map((row) => row.taskId)), evidence: new Set(evidence.map((row) => row.taskId)) };
}

@Injectable()
export class GoalsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly projects: ProjectsService,
    private readonly access: ProjectAccessService,
    private readonly tasks: TasksService,
    private readonly qaQueue: QaQueueService,
    private readonly activity: UserActivityService,
    private readonly events?: GoalsEventsService,
    private readonly push?: PushService,
  ) {}

  async list(userId: string, query: ListGoalsQueryDto): Promise<{ items: GoalCard[]; next: string | null }> {
    const projects = query.projectId
      ? [await this.access.assertProjectAccess(userId, query.projectId)]
      : await this.access.listAccessibleProjects(userId);
    if (projects.length === 0) return { items: [], next: null };

    const qb = this.dataSource.getRepository(Task).createQueryBuilder('task')
      .where('task.projectId IN (:...projectIds)', { projectIds: projects.map((project) => project.id) })
      .andWhere('task.parentTaskId IS NULL');
    if (query.systemId) qb.andWhere('task.systemId = :systemId', { systemId: query.systemId });
    if (query.stage) qb.andWhere('task.goalStage = :stage', { stage: query.stage });
    if (query.place) qb.andWhere('task.goalPlace = :place', { place: query.place });
    if (query.kind) whereKind(qb, query.kind);

    const q = query.q?.trim();
    const number = q ? parseTaskDisplayId(q) : null;
    if (number) {
      // A full number finds its goal even when archived.
      const owner = projects.find((project) => project.acronym === number.acronym);
      if (!owner) return { items: [], next: null };
      qb.andWhere('task.projectId = :owner AND task.taskNumber = :number', { owner: owner.id, number: number.taskNumber });
    } else {
      // The wall leaves archived goals out; the search and "Show earlier" find them.
      if (query.archived) qb.andWhere('task.archivedInCycleId IS NOT NULL');
      else if (!q) qb.andWhere('task.archivedInCycleId IS NULL');
      if (q) qb.andWhere('task.title ILIKE :q', { q: `%${q.replace(/[\\%_]/g, '\\$&')}%` });
    }

    // ponytail: offset cursor, a change between pages can repeat or skip a row; keyset if lists grow large.
    const offset = query.cursor ?? 0;
    const limit = query.limit ?? 50;
    const rows = await qb
      .orderBy('task.goalPosition', 'ASC', 'NULLS LAST')
      .addOrderBy('task.createdAt', 'DESC')
      .addOrderBy('task.id', 'ASC')
      .offset(offset)
      .limit(limit + 1)
      .getMany();
    return {
      items: await this.cards(rows.slice(0, limit), projects, userId),
      next: rows.length > limit ? String(offset + limit) : null,
    };
  }

  /** Every project the person can read, and since when it is on goals. */
  async projectStates(userId: string) {
    const imported: { id: string }[] = await this.dataSource.query(
      'SELECT DISTINCT project_id AS id FROM goal_imports WHERE undone_at IS NULL',
    );
    return (await this.access.listAccessibleProjects(userId)).map((project) => ({
      projectId: project.id,
      organizationId: project.organizationId,
      name: project.name,
      acronym: project.acronym,
      color: project.color ?? null,
      goalsSince: project.goalsSince,
      broughtOver: imported.some((row) => row.id === project.id),
    }));
  }

  /** Where an old card address (id or number) leads: a job leads to its goal. */
  async address(userId: string, card: string) {
    const repository = this.dataSource.getRepository(Task);
    const number = parseTaskDisplayId(card);
    let task: Task | null = null;
    if (number) {
      const owner = await this.projects.findByAcronym(number.acronym);
      if (owner) task = await repository.findOneBy({ projectId: owner.id, taskNumber: number.taskNumber });
    } else if (isUUID(card)) {
      task = await repository.findOneBy({ id: card });
    }
    if (!task) throw appError('TASK_NOT_FOUND');
    const project = await this.access.assertProjectAccess(userId, task.projectId);
    let goal = task;
    for (let depth = 0; goal.parentTaskId && depth < 10; depth += 1) {
      const parent = await repository.findOneBy({ id: goal.parentTaskId, projectId: project.id });
      if (!parent) break;
      goal = parent;
    }
    return {
      taskId: task.id,
      displayId: formatTaskDisplayId(project.acronym, task.taskNumber),
      organizationId: project.organizationId,
      projectId: project.id,
      goalsSince: project.goalsSince,
      goalDisplayId: formatTaskDisplayId(project.acronym, goal.taskNumber),
      jobId: goal.id === task.id ? null : task.id,
    };
  }

  async summary(userId: string): Promise<GoalProjectSummary[]> {
    const projects = await this.access.listAccessibleProjects(userId);
    if (projects.length === 0) return [];
    const goals = await this.dataSource.getRepository(Task).find({
      where: { projectId: In(projects.map((project) => project.id)), parentTaskId: IsNull(), archivedInCycleId: IsNull() },
      order: { createdAt: 'ASC' },
    });
    const cards = groupBy(await this.cards(goals, projects, userId), (card) => card.projectId);
    return projects.map((project) => {
      const own = cards.get(project.id) ?? [];
      return {
        projectId: project.id,
        organizationId: project.organizationId,
        name: project.name,
        acronym: project.acronym,
        color: project.color ?? null,
        blocks: own.map((card) => ({ id: card.id, stage: card.stage, need: card.need?.kind ?? null, kind: card.kind })),
        needs: own.filter((card) => card.need),
        ready: own.filter((card) => card.canStart).length,
      };
    });
  }

  async findOne(userId: string, orgId: string, projectId: string, goalId: string): Promise<Goal> {
    const project = await this.projects.findOne(userId, orgId, projectId);
    const manager = this.dataSource.manager;
    const task = await this.goalRow(manager, projectId, goalId);
    const where = { taskId: task.id };
    const all = { taskId: In(await goalAndSteps(manager, task.id)) };
    const [jobs, lines, needs, notes, rules, comments, evidence, waits, links] = await Promise.all([
      manager.find(Task, { where: { parentTaskId: task.id }, order: { createdAt: 'ASC', taskNumber: 'ASC' } }),
      manager.find(GoalLine, { where, order: { position: 'ASC' } }),
      // Of a step that was a card only the decisions count: its approval was for the card alone.
      manager.find(GoalNeed, { where: [where, { ...all, kind: 'decide' }], order: { createdAt: 'ASC' } }),
      manager.find(GoalNote, { where: all, order: { createdAt: 'ASC' } }),
      manager.find(SystemRule, {
        where: [
          { projectId, systemId: IsNull(), active: true },
          ...(task.systemId ? [{ projectId, systemId: task.systemId, active: true }] : []),
        ],
        order: { createdAt: 'ASC' },
      }),
      manager.countBy(TaskComment, where),
      manager.countBy(TaskEvidence, where),
      this.waitsFor([task], [project]),
      linksOf(manager, task, orgId, userId),
    ]);
    return {
      ...toGoal(task, {
        acronym: project.acronym,
        jobs,
        lines,
        needs,
        notes,
        rules,
        links,
        // Only a goal that could be worked on waits for a rule.
        taken: task.goalStage === 'ready' || task.goalStage === 'running' ? await ruleHolds(manager, task) : undefined,
        attached: await attachmentsOf(manager, jobs.map((job) => job.id)),
        waitsFor: waits.get(task.id) ?? [],
        hasComments: comments > 0,
        hasEvidence: evidence > 0,
      }),
      agentModels: (await agentModelsOf(manager, userId, projectId)).effective,
    };
  }

  /** For the routes that change a card already there. New goals need no switch. */
  async assertOnGoals(userId: string, orgId: string, projectId: string): Promise<void> {
    assertOnGoals(await this.projects.findOne(userId, orgId, projectId));
  }

  /** Creates the items without an id and changes the others. All or nothing. */
  async save(userId: string, orgId: string, projectId: string, items: SaveGoalDto[]): Promise<GoalCard[]> {
    if (items.length > MAX_ITEMS) throw appError('GOAL_TOO_MANY');
    if (items.some((item) => !item.id && !item.title)) throw appError('VAL_REQUEST');
    const project = await this.projects.findOne(userId, orgId, projectId);
    const written = await this.dataSource.transaction((manager) => this.write(manager, userId, orgId, projectId, items));
    await this.afterWrite(userId, orgId, project, written);
    return this.cards(written.saved, [project], userId);
  }

  /** The part of `save` inside a transaction. The caller runs `afterWrite` once the outermost one committed. */
  async write(manager: EntityManager, userId: string, orgId: string, projectId: string, items: SaveGoalDto[]) {
    // One writer per project: keeps the loop check and the "only add" rules true.
    await manager.query('SELECT id FROM projects WHERE id=$1 FOR UPDATE', [projectId]);
    const systems = await manager.findBy(ProjectSystem, { projectId });
    const saved: Task[] = [];
    const created: Task[] = [];
    const moved: Moved[] = [];
    for (const item of items) {
      let task: Task;
      if (item.id) {
        task = await this.goalRow(manager, projectId, item.id);
      } else {
        ({ saved: task } = await this.tasks.insertTask(manager, userId, orgId, projectId, {
          title: item.title!,
          status: statusOfStage(item.stage ?? 'backlog', false),
        }));
        task.goalStage = item.stage ?? 'backlog';
        // Set on create only: who added an item never changes.
        task.addedBy = item.addedBy ?? 'person';
        created.push(task);
      }
      const previous = task.status;
      this.applyFields(task, item, systems);
      if (item.after !== undefined) task.afterIds = [...new Set(item.after)];
      if (item.id && item.stage !== undefined) await this.applyStage(manager, task, item.stage);
      saved.push(await manager.save(task));
      if (task.status !== previous) moved.push({ task, previous });
      await this.addLines(manager, task.id, item.lines ?? []);
      await this.addJobs(manager, userId, orgId, task, item.jobs ?? []);
      // After the steps, so a point can name one of this same save.
      if (item.agreement !== undefined) await this.setAgreement(manager, task, item.agreement);
    }
    await this.checkAfter(manager, projectId, saved);
    return { saved, created, moved };
  }

  /** Activity, old status effects and live events of what `write` changed. Call after the commit. */
  async afterWrite(userId: string, orgId: string, project: Project, { saved, created, moved }: Awaited<ReturnType<GoalsService['write']>>) {
    for (const task of created) {
      this.activity.record({
        organizationId: orgId,
        actorUserId: userId,
        action: UserActivityAction.TASK_CREATED,
        entityType: 'task',
        entityId: task.id,
        summary: `Created task "${task.title}"`,
        metadata: { displayId: formatTaskDisplayId(project.acronym, task.taskNumber), projectId: project.id },
      });
    }
    await this.announce(userId, orgId, project, moved);
    for (const task of saved) this.events?.goal(project.id, task.id);
  }

  /**
   * The effects of an old status that changed with the goal stage. Call after the commit.
   * `finishedBy` is who is not told that a goal is finished; null when an agent finished it.
   */
  async announce(userId: string, orgId: string, project: Project, moved: Moved[], finishedBy: string | null = userId) {
    for (const { task, previous } of moved) {
      if (statusLeftQaTest(previous, task.status)) await this.qaQueue.removeTaskFromAllQueues(task.id);
      const displayId = formatTaskDisplayId(project.acronym, task.taskNumber);
      this.activity.record({
        organizationId: orgId,
        actorUserId: userId,
        action: UserActivityAction.TASK_STATUS_CHANGED,
        entityType: 'task',
        entityId: task.id,
        summary: `Moved task "${task.title}" (${displayId}) from ${previous} to ${task.status}`,
        metadata: { displayId, previousStatus: previous, status: task.status, projectId: project.id },
      });
      if (project.goalsSince && !task.parentTaskId && task.status === TaskStatus.DONE && previous !== TaskStatus.DONE) {
        await publishChange(this.dataSource.manager, task);
        if (this.push) void notifyFinished(this.dataSource.manager, this.push, task, project.name, displayId, finishedBy);
      }
    }
  }

  async updateLine(
    user: { id: string; username: string },
    orgId: string,
    projectId: string,
    goalId: string,
    lineId: string,
    dto: UpdateLineDto,
  ): Promise<Goal> {
    await this.projects.findOne(user.id, orgId, projectId);
    const manager = this.dataSource.manager;
    await this.goalRow(manager, projectId, goalId);
    const line = await manager.findOneBy(GoalLine, { id: lineId, taskId: goalId });
    if (!line) throw appError('GOAL_NOT_FOUND');
    if (dto.text !== undefined) line.text = dto.text;
    if (dto.done !== undefined) line.done = dto.done;
    if (dto.proof !== undefined) {
      line.proof = dto.proof && {
        text: dto.proof.text,
        url: dto.proof.url,
        evidenceId: dto.proof.evidenceId,
        by: user.username,
      };
    }
    await manager.save(line);
    this.events?.goal(projectId, goalId);
    return this.findOne(user.id, orgId, projectId, goalId);
  }

  async removeLine(userId: string, orgId: string, projectId: string, goalId: string, lineId: string): Promise<void> {
    await this.projects.findOne(userId, orgId, projectId);
    const manager = this.dataSource.manager;
    await this.goalRow(manager, projectId, goalId);
    const { affected } = await manager.delete(GoalLine, { id: lineId, taskId: goalId });
    if (!affected) throw appError('GOAL_NOT_FOUND');
    this.events?.goal(projectId, goalId);
  }

  /** Lets a stopped goal and its jobs carry on. Changes nothing else. */
  async carryOn(userId: string, orgId: string, projectId: string, goalId: string): Promise<void> {
    await this.projects.findOne(userId, orgId, projectId);
    await this.goalRow(this.dataSource.manager, projectId, goalId);
    await this.dataSource.query('UPDATE tasks SET stopped=false WHERE stopped AND (id=$1 OR parent_task_id=$1)', [goalId]);
    this.events?.goal(projectId, goalId);
  }

  async listSystems(userId: string, orgId: string, projectId: string): Promise<ProjectSystem[]> {
    await this.projects.findOne(userId, orgId, projectId);
    return this.dataSource.getRepository(ProjectSystem).find({
      where: { projectId },
      order: { sortOrder: 'ASC', name: 'ASC' },
    });
  }

  async createSystem(userId: string, orgId: string, projectId: string, dto: CreateSystemDto): Promise<ProjectSystem> {
    await this.projects.findOne(userId, orgId, projectId);
    const repository = this.dataSource.getRepository(ProjectSystem);
    // Two levels only: a feature cannot have features.
    if (dto.parentId && !(await repository.existsBy({ id: dto.parentId, projectId, parentId: IsNull() }))) {
      throw appError('GOAL_SYSTEM_OTHER_PROJECT');
    }
    return repository.save(repository.create({ ...dto, projectId }));
  }

  async updateSystem(
    userId: string,
    orgId: string,
    projectId: string,
    systemId: string,
    dto: UpdateSystemDto,
  ): Promise<ProjectSystem> {
    await this.projects.findOne(userId, orgId, projectId);
    const repository = this.dataSource.getRepository(ProjectSystem);
    const system = await repository.findOneBy({ id: systemId, projectId });
    if (!system) throw appError('GOAL_SYSTEM_OTHER_PROJECT');
    return repository.save(Object.assign(system, dto));
  }

  /** Goals lose the system (database rule); its rules and its features' rules stay, turned off. */
  async deleteSystem(userId: string, orgId: string, projectId: string, systemId: string): Promise<void> {
    await this.projects.findOne(userId, orgId, projectId);
    await this.dataSource.transaction(async (manager) => {
      const system = await manager.findOneBy(ProjectSystem, { id: systemId, projectId });
      if (!system) throw appError('GOAL_SYSTEM_OTHER_PROJECT');
      const features = await manager.findBy(ProjectSystem, { parentId: systemId });
      await manager.update(SystemRule, { systemId: In([systemId, ...features.map((row) => row.id)]) }, { active: false });
      await manager.delete(ProjectSystem, { id: systemId });
    });
  }

  /** A goal is a card without a parent. */
  async goalRow(manager: EntityManager, projectId: string, goalId: string): Promise<Task> {
    const task = await manager.findOneBy(Task, { id: goalId, projectId, parentTaskId: IsNull() });
    if (!task) throw appError('GOAL_NOT_FOUND');
    return task;
  }

  private applyFields(task: Task, item: SaveGoalDto, systems: ProjectSystem[]) {
    if (item.title !== undefined) task.title = item.title;
    if (item.objective !== undefined) task.goalObjective = item.objective;
    // Written directly: the old bug report path would move the card back to To Do.
    if (item.kind !== undefined) {
      task.isBug = item.kind === 'bug';
      // An older tool sends 'goal' for anything that is not a bug, so it never wipes a kind.
      if (item.kind !== 'goal') task.goalKind = item.kind === 'bug' ? null : item.kind;
    }
    if (item.place !== undefined) task.goalPlace = item.place;
    if (item.size !== undefined) task.goalSize = item.size;
    if (item.limits !== undefined) task.goalLimits = item.limits;
    if (item.touches !== undefined) task.touches = item.touches;
    if (item.agents !== undefined) task.goalAgents = item.agents;

    const find = (id: string) => systems.find((row) => row.id === id);
    if (item.systemId !== undefined) {
      if (item.systemId && !(find(item.systemId) && !find(item.systemId)!.parentId)) {
        throw appError('GOAL_SYSTEM_OTHER_PROJECT');
      }
      task.systemId = item.systemId;
      // A feature of another system does not follow.
      if (task.featureId && find(task.featureId)?.parentId !== item.systemId) task.featureId = null;
    }
    if (item.featureId !== undefined) {
      if (item.featureId) {
        const parentId = find(item.featureId)?.parentId;
        if (!parentId || (item.systemId !== undefined && item.systemId !== parentId)) {
          throw appError('GOAL_SYSTEM_OTHER_PROJECT');
        }
        task.systemId = parentId;
      }
      task.featureId = item.featureId;
    }
  }

  /** A stage change derives the old status, with the same effects as moving the card. */
  async applyStage(manager: EntityManager, task: Task, stage: GoalStage) {
    if (stage === task.goalStage) return;
    if (stage === 'ready' && (await waitsForDecision(manager, task.id))) {
      throw appError('GOAL_NEEDS_ANSWER');
    }
    // Sent back to be built again: the look it asked for is out of date, and would keep it from starting.
    if (stage === 'ready') {
      await manager.update(GoalNeed, { taskId: task.id, kind: 'approve', state: 'open' }, { state: 'withdrawn' });
    }
    // A goal reopened after the week comes back to the wall.
    if (stage !== 'done') task.archivedInCycleId = null;
    // A finished goal owns no rule, and a reopened one starts again.
    else task.goalStartedAt = null;
    const openApprove = await manager.existsBy(GoalNeed, { taskId: task.id, kind: 'approve', state: 'open' });
    const status = statusOfStage(stage, openApprove);
    task.goalStage = stage;
    if (status === task.status) return;
    task.status = status;
    if (status === TaskStatus.DONE) {
      await this.tasks.guardManualDone(manager, task.projectId, task.id);
      await this.tasks.completeAllSubtasks(task.id, manager.getRepository(Task));
    }
  }

  private async addLines(manager: EntityManager, taskId: string, texts: string[]) {
    if (texts.length === 0) return;
    const lines = await manager.findBy(GoalLine, { taskId });
    const known = new Set(lines.map((line) => line.text));
    let position = lines.reduce((max, line) => Math.max(max, line.position + 1), 0);
    for (const text of texts) {
      if (known.has(text)) continue;
      known.add(text);
      await manager.save(manager.create(GoalLine, { taskId, position: position++, text }));
    }
  }

  async addJobs(
    manager: EntityManager,
    userId: string,
    orgId: string,
    goal: Task,
    jobs: NonNullable<SaveGoalDto['jobs']>,
  ) {
    if (jobs.length === 0) return;
    const steps = await manager.find(Task, {
      where: { parentTaskId: goal.id },
      order: { createdAt: 'ASC', taskNumber: 'ASC' },
    });
    const sent = new Set<string>();
    const waits: Array<[Task, string[]]> = [];
    const now = new Date();
    for (const job of jobs) {
      if (sent.has(job.title)) continue;
      sent.add(job.title);
      let step = steps.find((row) => row.title === job.title);
      if (step) {
        // Of a step already there only what it waits for, touches and its rules can change, while nobody works on it.
        if (job.after === undefined && job.touches === undefined && job.rules === undefined) continue;
        if (step.goalStage === 'done' || isHeld(step, now)) continue;
      } else {
        const done = goal.goalStage === 'done';
        // Attached after the insert: the parent may be uncommitted, and it is already checked.
        const { saved } = await this.tasks.insertTask(manager, userId, orgId, goal.projectId, {
          title: job.title,
          status: done ? TaskStatus.DONE : TaskStatus.TODO,
        });
        saved.parentTaskId = goal.id;
        saved.jobSteps = job.steps ?? [];
        step = saved;
        steps.push(step);
      }
      if (job.touches !== undefined) step.touches = job.touches;
      if (job.rules !== undefined) step.jobRules = [...new Set(job.rules)];
      await manager.save(step);
      if (job.after !== undefined) waits.push([step, job.after]);
    }
    await this.linkSteps(manager, goal.projectId, steps, waits);
  }

  /** The id of the step named by id, title or number; refuses a name no step has. */
  private async stepIds(manager: EntityManager, projectId: string, steps: Task[]) {
    const { acronym } = await manager.findOneByOrFail(Project, { id: projectId });
    return (ref: string): string => {
      const number = parseTaskDisplayId(ref);
      const found =
        steps.find((step) => step.id === ref) ??
        steps.find((step) => step.title === ref) ??
        (number?.acronym === acronym ? steps.find((step) => step.taskNumber === number.taskNumber) : undefined);
      if (!found) throw appError('GOAL_STEP_UNKNOWN');
      return found.id;
    };
  }

  /** Replaces the whole agreement. */
  private async setAgreement(manager: EntityManager, goal: Task, points: NonNullable<SaveGoalDto['agreement']>) {
    const steps = await manager.find(Task, { where: { parentTaskId: goal.id } });
    const idOf = await this.stepIds(manager, goal.projectId, steps);
    goal.goalAgreement = points.map(({ text, owner = 'lead' }) => ({
      text,
      owner: owner === 'person' || owner === 'lead' ? owner : idOf(owner),
    }));
    await manager.save(goal);
  }

  /** Once every step exists: finds the ones named in `after` and refuses a circle. */
  private async linkSteps(manager: EntityManager, projectId: string, steps: Task[], waits: Array<[Task, string[]]>) {
    if (waits.length === 0) return;
    const idOf = await this.stepIds(manager, projectId, steps);
    for (const [step, refs] of waits) step.afterIds = [...new Set(refs.map(idOf))];
    const after = new Map(steps.map((step) => [step.id, step.afterIds ?? []]));
    for (const [step] of waits) {
      const seen = new Set<string>();
      const queue = [...step.afterIds];
      for (const id of queue) {
        if (id === step.id) throw appError('GOAL_STEPS_CIRCLE');
        if (seen.has(id)) continue;
        seen.add(id);
        queue.push(...(after.get(id) ?? []));
      }
      await manager.save(step);
    }
  }

  /** Every goal waited for is in the project, and no chain leads back to a saved goal. */
  private async checkAfter(manager: EntityManager, projectId: string, saved: Task[]) {
    const changed = saved.filter((task) => task.afterIds?.length);
    if (changed.length === 0) return;
    const goals = await manager.find(Task, {
      where: { projectId, parentTaskId: IsNull() },
      select: { id: true, afterIds: true },
    });
    const after = new Map(goals.map((goal) => [goal.id, goal.afterIds]));
    for (const task of changed) {
      const seen = new Set<string>();
      const queue = [...task.afterIds];
      for (const id of queue) {
        if (id === task.id) throw appError('GOAL_WAITS_ITSELF');
        if (seen.has(id)) continue;
        seen.add(id);
        queue.push(...(after.get(id) ?? []));
      }
      if (task.afterIds.some((id) => !after.has(id))) throw appError('GOAL_NOT_FOUND');
    }
  }

  /** Goal id to the display ids it still waits for. */
  private async waitsFor(goals: Task[], projects: Project[]): Promise<Map<string, string[]>> {
    const ids = [...new Set(goals.flatMap((goal) => goal.afterIds ?? []))];
    const targets = ids.length
      ? await this.dataSource.getRepository(Task).findBy({ id: In(ids), projectId: In(projects.map((p) => p.id)) })
      : [];
    const acronyms = new Map(projects.map((project) => [project.id, project.acronym]));
    const open = new Map(
      targets
        .filter((target) => target.goalStage !== 'done')
        .map((target) => [target.id, formatTaskDisplayId(acronyms.get(target.projectId)!, target.taskNumber)]),
    );
    return new Map(goals.map((goal) => [goal.id, (goal.afterIds ?? []).flatMap((id) => open.get(id) ?? [])]));
  }

  /** Without a person the cards name no design: whether it can be opened depends on who looks. */
  async cards(goals: Task[], projects: Project[], userId?: string): Promise<GoalCard[]> {
    if (goals.length === 0) return [];
    const ids = goals.map((goal) => goal.id);
    const manager = this.dataSource.manager;
    const jobs = await manager.findBy(Task, { parentTaskId: In(ids) });
    // A step that was a card keeps its pages and designs; the card of its module shows them.
    const goalOf = new Map([...ids.map((id) => [id, id] as const), ...jobs.map((job) => [job.id, job.parentTaskId!] as const)]);
    const all = [...goalOf.keys()];
    const [lines, needs, waits, batches, pages, designs] = await Promise.all([
      manager.find(GoalLine, { where: { taskId: In(ids) }, select: { taskId: true, done: true } }),
      manager.find(GoalNeed, { where: { taskId: In(ids), state: 'open' }, order: { createdAt: 'ASC' } }),
      this.waitsFor(goals, projects),
      // ponytail: a taken batch marks its ready goals for a day, so a session that died does not mark them for ever.
      manager.createQueryBuilder(GoalBatch, 'batch')
        .where(`batch.taskIds && :ids::uuid[] AND batch.takenAt > now() - interval '1 day'`, { ids })
        .getMany(),
      manager.find(ProjectDiscussion, {
        where: { taskIds: ArrayOverlap(all), state: Not('closed') },
        select: { id: true, taskIds: true, state: true },
        order: { createdAt: 'ASC' },
      }),
      userId ? designsOf(manager, userId, all) : [],
    ]);
    const designOf = groupBy(designs, (design) => goalOf.get(design.goalId)!);
    // Oldest first, so the newest page of a goal is the one that stays.
    const pageOf = new Map(pages.flatMap((page) => page.taskIds.map((id) => [goalOf.get(id) ?? id, page] as const)));
    // ponytail: reads the blocks of every open page shown; store the count on the page when boards get slow.
    const open = goals.flatMap((goal) => {
      const page = goal.goalStage === 'done' ? undefined : pageOf.get(goal.id);
      return page?.state === 'open' ? [page.id] : [];
    });
    const asked = open.length
      ? await manager.find(ProjectDiscussion, { where: { id: In(open) }, select: { id: true, blocks: true, answers: true } })
      : [];
    const left = new Map(asked.map((page) => [page.id, toAnswer(page.blocks, page.answers)]));
    const discussionOf = (goal: Task): Pick<GoalCard, 'discussionId' | 'toAnswer'> => {
      const page = pageOf.get(goal.id);
      if (!page) return {};
      const count = page.state === 'answered' ? 0 : left.get(page.id);
      return { discussionId: page.id, ...(count !== undefined && { toAnswer: count }) };
    };
    const queued = new Set(batches.flatMap((batch) => batch.taskIds));
    const jobsOf = groupBy(jobs, (job) => job.parentTaskId!);
    const linesOf = groupBy(lines, (line) => line.taskId);
    const needsOf = groupBy(needs, (need) => need.taskId);
    const acronyms = new Map(projects.map((project) => [project.id, project.acronym]));
    return goals.map((goal) => ({
      ...toGoalCard(goal, {
        acronym: acronyms.get(goal.projectId)!,
        jobs: jobsOf.get(goal.id) ?? [],
        lines: linesOf.get(goal.id) ?? [],
        needs: needsOf.get(goal.id) ?? [],
        waitsFor: waits.get(goal.id) ?? [],
      }),
      ...(goal.goalStage === 'ready' && queued.has(goal.id) && { queued: true as const }),
      ...discussionOf(goal),
      ...(designOf.has(goal.id) && {
        design: { url: designOf.get(goal.id)![0].url, toReview: designOf.get(goal.id)![0].review === 'waiting' },
      }),
    }));
  }
}
