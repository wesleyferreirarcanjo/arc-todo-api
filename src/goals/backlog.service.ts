import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager, In, IsNull } from 'typeorm';
import { formatTaskDisplayId } from '../common/utils/acronym.util';
import { appError } from '../errors/app-errors';
import { ProjectsService } from '../projects/projects.service';
import { TaskComment } from '../tasks/task-comment.entity';
import { TaskEvidence } from '../tasks/task-evidence.entity';
import { Task } from '../tasks/task.entity';
import { TaskStatus } from '../tasks/task.enums';
import { TasksService } from '../tasks/tasks.service';
import { BulkAction, insertBefore, mayRestore, parseAction } from './backlog.util';
import { BeforeDto, BulkGoalsDto, SortBacklogDto } from './dto/backlog.dto';
import { GoalLine } from './goal-line.entity';
import { GoalsEventsService } from './goals-events.service';
import { GoalNote } from './goal-note.entity';
import type { Place } from './goal-stage.util';
import { GoalTip } from './goal-tip.entity';
import { GoalsService } from './goals.service';
import { ProjectSystem } from './project-system.entity';

export type Before = BeforeDto;
type Extras = Partial<Pick<Before, 'created' | 'lineId' | 'noteId' | 'commentId' | 'tipId'>>;
type Goals = Map<string, Task>;

const SEEN_BY_AI = 'Already works, seen by the AI';

function snapshot(task: Task): Before {
  return {
    id: task.id,
    stage: task.goalStage,
    place: task.goalPlace,
    size: task.goalSize,
    position: task.goalPosition,
    systemId: task.systemId,
    featureId: task.featureId,
    suggestion: task.goalSuggestion,
    updatedAt: '',
  };
}

/** What a change touched: the values from before, stamped with the version the change left. */
class Changes {
  private readonly rows = new Map<string, { task: Task; before: Before; extras: Extras }>();

  touch(task: Task, extras: Extras = {}): Task {
    const row = this.rows.get(task.id) ?? { task, before: snapshot(task), extras: {} };
    Object.assign(row.extras, extras);
    this.rows.set(task.id, row);
    return task;
  }

  async commit(manager: EntityManager): Promise<Before[]> {
    const changed = [...this.rows.values()].filter(
      ({ task, before, extras }) =>
        Object.keys(extras).length > 0 || JSON.stringify(snapshot(task)) !== JSON.stringify(before),
    );
    if (changed.length === 0) return [];
    await manager.save(changed.map((row) => row.task));
    const saved = await manager.find(Task, {
      where: { id: In(changed.map((row) => row.task.id)) },
      select: { id: true, updatedAt: true },
    });
    const versions = new Map(saved.map((task) => [task.id, task.updatedAt.toISOString()]));
    return changed.map(({ before, extras }) => ({ ...before, ...extras, updatedAt: versions.get(before.id)! }));
  }
}

const unsorted = (task: Task) => task.goalStage === 'backlog' && !task.archivedInCycleId;

/** The Next list in the order the person sees: position, then newest first. */
function nextList(goals: Goals, without: Set<string>): Task[] {
  return [...goals.values()]
    .filter((task) => unsorted(task) && task.goalPlace === 'next' && !without.has(task.id))
    .sort(
      (a, b) =>
        (a.goalPosition ?? Number.MAX_VALUE) - (b.goalPosition ?? Number.MAX_VALUE) ||
        b.createdAt.getTime() - a.createdAt.getTime() ||
        a.id.localeCompare(b.id),
    );
}

function moveToNext(goals: Goals, changes: Changes, tasks: Task[], beforeId: string | null) {
  if (tasks.length === 0) return;
  const ids = tasks.map((task) => task.id);
  const list = nextList(goals, new Set(ids)).map((task) => ({ id: task.id, position: task.goalPosition }));
  for (const task of tasks) changes.touch(task).goalPlace = 'next';
  for (const [id, position] of insertBefore(list, ids, beforeId)) changes.touch(goals.get(id)!).goalPosition = position;
}

function putIn(goals: Goals, changes: Changes, tasks: Task[], place: Place) {
  const moving = tasks.filter((task) => task.goalPlace !== place);
  if (place === 'next') return moveToNext(goals, changes, moving, null);
  for (const task of moving) Object.assign(changes.touch(task), { goalPlace: place, goalPosition: null });
}

/** A system is a top row, a feature is a child of it. */
function inSystem(systems: ProjectSystem[], systemId?: string, featureId?: string) {
  const feature = featureId ? systems.find((row) => row.id === featureId && row.parentId) : undefined;
  const wanted = feature?.parentId ?? systemId;
  const system = systems.find((row) => row.id === wanted && !row.parentId);
  return {
    ok: (!featureId || (!!feature && (!systemId || systemId === feature.parentId))) && (!wanted || !!system),
    systemId: system?.id,
    featureId: feature?.id,
  };
}

@Injectable()
export class BacklogService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly projects: ProjectsService,
    private readonly tasks: TasksService,
    private readonly goals: GoalsService,
    private readonly events?: GoalsEventsService,
  ) {}

  /** The goal agents take next: the Ready list in the person's order. */
  nextGoal(projectId: string): Promise<Task | null> {
    return this.dataSource.getRepository(Task).findOne({
      where: { projectId, goalStage: 'ready', parentTaskId: IsNull(), archivedInCycleId: IsNull() },
      order: { goalPosition: { direction: 'ASC', nulls: 'LAST' }, taskNumber: 'ASC' },
    });
  }

  async bulk(userId: string, orgId: string, projectId: string, dto: BulkGoalsDto): Promise<{ changed: Before[] }> {
    const action = parseAction(dto.action);
    if (!action || (action === 'restore') !== !!dto.rows) throw appError('VAL_REQUEST');
    return this.write(userId, orgId, projectId, async (manager) => {
      if (action === 'restore') return this.restore(manager, projectId, dto.rows!);
      const ids = [...new Set(dto.ids)];
      const goals = await this.load(manager, projectId, ids);
      if (ids.some((id) => !goals.has(id))) throw appError('GOAL_NOT_FOUND');
      const changes = new Changes();
      // Only what has not started is part of the backlog.
      await this.apply(manager, projectId, goals, changes, ids.map((id) => goals.get(id)!).filter(unsorted), action);
      return changes.commit(manager);
    });
  }

  async listTips(userId: string, orgId: string, projectId: string) {
    await this.projects.findOne(userId, orgId, projectId);
    const manager = this.dataSource.manager;
    const tips = await manager.find(GoalTip, { where: { projectId, state: 'open' }, order: { createdAt: 'ASC' } });
    if (tips.length === 0) return [];
    const goals = await this.load(manager, projectId, []);
    // A tip about an item that was dropped or started is no longer a question.
    return tips
      .filter((tip) => tip.goalIds.every((id) => goals.has(id) && goals.get(id)!.goalPlace !== 'dropped'))
      .map(({ id, kind, goalIds, ask, why, parts }) => ({ id, projectId, kind, goalIds, ask, why, parts }));
  }

  async leaveTip(userId: string, orgId: string, projectId: string, tipId: string): Promise<{ changed: Before[] }> {
    return this.write(userId, orgId, projectId, async (manager) => {
      const tip = await this.openTip(manager, projectId, tipId);
      await manager.update(GoalTip, { id: tip.id }, { state: 'left' });
      return [];
    });
  }

  async acceptTip(userId: string, orgId: string, projectId: string, tipId: string): Promise<{ changed: Before[] }> {
    const project = await this.projects.findOne(userId, orgId, projectId);
    return this.write(userId, orgId, projectId, async (manager) => {
      const tip = await this.openTip(manager, projectId, tipId);
      const goals = await this.load(manager, projectId, tip.goalIds);
      const named = tip.goalIds.map((id) => goals.get(id));
      if (named.some((task) => !task || !unsorted(task) || task.goalPlace === 'dropped')) {
        throw appError('GOAL_CHANGED_SINCE');
      }
      const [first, ...others] = named as Task[];
      const changes = new Changes();
      // Undo reopens the tip.
      changes.touch(first, { tipId: tip.id });

      if (tip.kind === 'same') {
        const texts: string[] = [];
        for (const other of others) {
          const lines = await manager.find(GoalLine, { where: { taskId: other.id }, order: { position: 'ASC' } });
          texts.push(
            [
              `Joined from ${formatTaskDisplayId(project.acronym, other.taskNumber)}: ${other.title}`,
              other.goalObjective,
              other.businessDescription ?? other.description,
              other.planCodeDescription,
              other.testDescription,
              ...lines.map((line) => `- ${line.text}`),
            ]
              .filter(Boolean)
              .join('\n\n'),
          );
          const note = await manager.save(
            manager.create(GoalNote, {
              taskId: other.id,
              kind: 'reply',
              agent: null,
              body: { text: `Joined into ${formatTaskDisplayId(project.acronym, first.taskNumber)}.` },
            }),
          );
          changes.touch(other, { noteId: note.id });
        }
        if (texts.length) {
          const comment = await manager.save(
            manager.create(TaskComment, { taskId: first.id, body: texts.join('\n\n---\n\n'), createdById: userId }),
          );
          changes.touch(first, { commentId: comment.id });
        }
        putIn(goals, changes, others, 'dropped');
      } else if (tip.kind === 'done') {
        for (const task of [first, ...others]) {
          const lines = await manager.findBy(GoalLine, { taskId: task.id });
          const line = await manager.save(
            manager.create(GoalLine, {
              taskId: task.id,
              position: lines.reduce((max, row) => Math.max(max, row.position + 1), 0),
              text: 'Already works',
              done: true,
              proof: { text: SEEN_BY_AI, by: 'AI' },
            }),
          );
          changes.touch(task, { lineId: line.id });
          // ponytail: Undo reopens the goal, not jobs this closed; backlog items normally have none.
          await this.goals.applyStage(manager, task, 'done');
        }
      } else if (tip.kind === 'split') {
        const parts: Task[] = [];
        for (const title of tip.parts ?? []) {
          const { saved } = await this.tasks.insertTask(manager, userId, orgId, projectId, {
            title,
            status: TaskStatus.TODO,
          });
          Object.assign(saved, {
            addedBy: 'ai',
            goalStage: 'backlog',
            goalPlace: first.goalPlace,
            systemId: first.systemId,
            featureId: first.featureId,
          });
          await manager.save(saved);
          goals.set(saved.id, saved);
          changes.touch(saved, { created: true });
          parts.push(saved);
        }
        // The parts take the place the big one had.
        if (first.goalPlace === 'next') moveToNext(goals, changes, parts, first.id);
        putIn(goals, changes, [first], 'dropped');
      } else if (tip.kind === 'drop') {
        putIn(goals, changes, [first, ...others], 'dropped');
      } else {
        const tasks = [first, ...others];
        const moved = new Set(tasks.map((task) => task.id));
        moveToNext(goals, changes, tasks, nextList(goals, moved)[0]?.id ?? null);
      }

      await manager.update(GoalTip, { id: tip.id }, { state: 'accepted' });
      return changes.commit(manager);
    });
  }

  /** The AI's proposals. Writes suggestions and tips only: no item moves. */
  async sort(userId: string, orgId: string, projectId: string, dto: SortBacklogDto) {
    await this.projects.findOne(userId, orgId, projectId);
    const sorted = await this.dataSource.transaction(async (manager) => {
      await this.lock(manager, projectId);
      const goals = await this.load(manager, projectId, []);
      const systems = await manager.findBy(ProjectSystem, { projectId });
      const found = (id: string) => {
        const task = goals.get(id);
        if (!task) throw appError('GOAL_NOT_FOUND');
        return task;
      };
      for (const item of dto.items) {
        const where = inSystem(systems, item.systemId, item.featureId);
        if (!where.ok) throw appError('GOAL_SYSTEM_OTHER_PROJECT');
        const task = found(item.goalId);
        task.goalSuggestion = {
          place: item.place,
          size: item.size,
          ...(where.systemId && { systemId: where.systemId }),
          ...(where.featureId && { featureId: where.featureId }),
          why: item.why,
        };
        await manager.save(task);
      }

      const open = await manager.findBy(GoalTip, { projectId, state: 'open' });
      const key = (kind: string, ids: string[]) => `${kind}:${[...ids].sort().join()}`;
      const known = new Map(open.map((tip) => [key(tip.kind, tip.goalIds), tip]));
      for (const tip of dto.tips ?? []) {
        const goalIds = [...new Set(tip.goalIds)];
        goalIds.forEach(found);
        const wrong =
          (tip.kind === 'same' && goalIds.length < 2) ||
          (tip.kind === 'split' && (goalIds.length !== 1 || !tip.parts?.length));
        if (wrong) throw appError('VAL_REQUEST');
        const tipKey = key(tip.kind, goalIds);
        const row = known.get(tipKey) ?? manager.create(GoalTip, { projectId, kind: tip.kind, state: 'open' });
        Object.assign(row, { goalIds, ask: tip.ask, why: tip.why, parts: tip.parts ?? null });
        known.set(tipKey, await manager.save(row));
      }
      return { suggested: dto.items.length, tips: dto.tips?.length ?? 0 };
    });
    for (const id of new Set(dto.items.map((item) => item.goalId))) this.events?.goal(projectId, id);
    return sorted;
  }

  async sortText(userId: string, orgId: string, projectId: string): Promise<{ text: string }> {
    const { name } = await this.projects.findOne(userId, orgId, projectId);
    return {
      text:
        `/goal Every new item of the ${name} backlog has a system, a size and a place, and twins are marked.\n` +
        'Read them with list_goals and answer with sort_backlog. Do not start any work. ' +
        'Ask me only when two items really disagree.',
    };
  }

  /** One change of one project at a time. */
  private async write(
    userId: string,
    orgId: string,
    projectId: string,
    change: (manager: EntityManager) => Promise<Before[]>,
  ): Promise<{ changed: Before[] }> {
    await this.projects.findOne(userId, orgId, projectId);
    const changed = await this.dataSource.transaction(async (manager) => {
      await this.lock(manager, projectId);
      return change(manager);
    });
    for (const row of changed) this.events?.goal(projectId, row.id);
    return { changed };
  }

  private lock(manager: EntityManager, projectId: string) {
    return manager.query('SELECT id FROM projects WHERE id=$1 FOR UPDATE', [projectId]);
  }

  /** Every item of the backlog, and the named goals in any stage. */
  private async load(manager: EntityManager, projectId: string, ids: string[]): Promise<Goals> {
    const own = { projectId, parentTaskId: IsNull() };
    const rows = await manager.find(Task, {
      where: [{ ...own, goalStage: 'backlog', archivedInCycleId: IsNull() }, { ...own, id: In(ids) }],
    });
    return new Map(rows.map((task) => [task.id, task]));
  }

  private async openTip(manager: EntityManager, projectId: string, tipId: string): Promise<GoalTip> {
    const tip = await manager.findOneBy(GoalTip, { id: tipId, projectId, state: 'open' });
    if (!tip) throw appError('GOAL_CHANGED_SINCE');
    return tip;
  }

  private async apply(
    manager: EntityManager,
    projectId: string,
    goals: Goals,
    changes: Changes,
    tasks: Task[],
    action: Exclude<BulkAction, 'restore'>,
  ) {
    if (action === 'plan') {
      for (const task of tasks) {
        const ready = task.goalSize === 'small' && (await manager.existsBy(GoalLine, { taskId: task.id }));
        await this.goals.applyStage(manager, changes.touch(task), ready ? 'ready' : 'discuss');
      }
    } else if (action === 'accept') {
      const systems = await manager.findBy(ProjectSystem, { projectId });
      const toNext: Task[] = [];
      for (const task of tasks) {
        const to = task.goalSuggestion;
        if (!to) continue;
        changes.touch(task);
        task.goalSize = to.size;
        const where = inSystem(systems, to.systemId, to.featureId);
        // A system deleted since the suggestion is left out.
        if (where.systemId) {
          if (task.systemId !== where.systemId) task.featureId = null;
          task.systemId = where.systemId;
          if (where.featureId) task.featureId = where.featureId;
        }
        task.goalSuggestion = null;
        if (to.place === 'next' && task.goalPlace !== 'next') toNext.push(task);
        else putIn(goals, changes, [task], to.place);
      }
      moveToNext(goals, changes, toNext, null);
    } else if ('size' in action) {
      for (const task of tasks) changes.touch(task).goalSize = action.size;
    } else if ('place' in action) {
      putIn(goals, changes, tasks, action.place);
    } else {
      const moved = new Set(tasks.map((task) => task.id));
      const target = action.before;
      if (target !== null && !nextList(goals, moved).some((task) => task.id === target)) {
        throw appError('GOAL_CHANGED_SINCE');
      }
      moveToNext(goals, changes, tasks, target);
    }
  }

  /** Puts the values from before back. All or nothing. */
  private async restore(manager: EntityManager, projectId: string, rows: BeforeDto[]): Promise<Before[]> {
    const goals = await this.load(manager, projectId, rows.map((row) => row.id));
    if (rows.some((row) => !mayRestore(row, goals.get(row.id)))) throw appError('GOAL_CHANGED_SINCE');
    const systems = new Set((await manager.findBy(ProjectSystem, { projectId })).map((row) => row.id));
    const system = (id: string | null | undefined) => (id && systems.has(id) ? id : null);
    const changes = new Changes();
    for (const row of rows) {
      const task = goals.get(row.id)!;
      const taskId = task.id;
      if (row.created) {
        await this.removeCreated(manager, task);
        continue;
      }
      changes.touch(task);
      await this.goals.applyStage(manager, task, row.stage);
      task.goalPlace = row.place ?? null;
      task.goalSize = row.size ?? null;
      task.goalPosition = row.position ?? null;
      task.systemId = system(row.systemId);
      if (row.featureId !== undefined) task.featureId = system(row.featureId);
      if (row.suggestion !== undefined) task.goalSuggestion = row.suggestion && { ...row.suggestion };
      if (row.lineId) await manager.delete(GoalLine, { id: row.lineId, taskId });
      if (row.noteId) await manager.delete(GoalNote, { id: row.noteId, taskId });
      if (row.commentId) await manager.delete(TaskComment, { id: row.commentId, taskId });
      if (row.tipId) await this.reopenTip(manager, projectId, row.tipId);
    }
    return changes.commit(manager);
  }

  /** A part made by a split goes away again, unless something was added to it. */
  private async removeCreated(manager: EntityManager, task: Task) {
    const taskId = task.id;
    const used =
      task.goalStage !== 'backlog' ||
      (await manager.existsBy(Task, { parentTaskId: taskId })) ||
      (await manager.existsBy(TaskComment, { taskId })) ||
      (await manager.existsBy(TaskEvidence, { taskId }));
    if (used) throw appError('GOAL_CHANGED_SINCE');
    await manager.delete(Task, { id: taskId });
  }

  private async reopenTip(manager: EntityManager, projectId: string, tipId: string) {
    const tip = await manager.findOneBy(GoalTip, { id: tipId, projectId, state: 'accepted' });
    if (!tip) return;
    // The AI may have asked the same again in the meantime.
    const open = await manager.findBy(GoalTip, { projectId, kind: tip.kind, state: 'open' });
    const same = open.some((other) => [...other.goalIds].sort().join() === [...tip.goalIds].sort().join());
    if (!same) await manager.update(GoalTip, { id: tip.id }, { state: 'open' });
  }
}
