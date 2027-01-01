// Cards grouped into one module: which cards may move, and whether the module still is as the grouping left it.
import { createHash } from 'node:crypto';
import { EntityManager, In, IsNull } from 'typeorm';
import { Task } from '../tasks/task.entity';
import { GoalLine } from './goal-line.entity';
import { GoalNeed } from './goal-need.entity';

export type Groupable = { cards: Task[]; jobs: Task[] };

const held = (task: Task) => !!task.heldUntil && task.heldUntil > new Date();

/** The cards of a group (in the order of `ids`) and their jobs, or null when one no longer fits. */
export async function groupable(manager: EntityManager, projectId: string, ids: string[]): Promise<Groupable | null> {
  const rows = await manager.findBy(Task, { id: In(ids), projectId, parentTaskId: IsNull() });
  const cards = ids.flatMap((id) => rows.find((row) => row.id === id) ?? []);
  if (cards.length !== ids.length) return null;
  const jobs = await manager.find(Task, {
    where: { parentTaskId: In(ids) },
    order: { createdAt: 'ASC', taskNumber: 'ASC' },
  });
  const fits =
    cards.every(
      (card) =>
        (card.goalStage === 'backlog' || card.goalStage === 'ready') &&
        card.goalPlace !== 'dropped' &&
        !card.archivedInCycleId,
    ) &&
    [...cards, ...jobs].every((row) => !row.stopped && !held(row)) &&
    !(await manager.existsBy(GoalNeed, { taskId: In(ids), state: 'open' })) &&
    // One level only: a job with cards of its own cannot become a step.
    !(jobs.length && (await manager.existsBy(Task, { parentTaskId: In(jobs.map((job) => job.id)) })));
  return fits ? { cards, jobs } : null;
}

type MovedRow = { id: string; stage: string; parentTaskId?: string | null; afterIds?: string[] };
type MovedLine = { id: string; taskId: string; position: number };

const byId = <T extends { id: string }>(rows: T[]) => [...rows].sort((a, b) => a.id.localeCompare(b.id));

/**
 * One value for the module as the grouping left it (its steps, finish lines and questions) and for
 * what Undo puts back. Undo is refused when the value it computes is another one.
 */
export async function moduleSeen(
  manager: EntityManager,
  moduleId: string,
  rows: MovedRow[],
  moved: MovedLine[],
): Promise<string> {
  const steps = await manager.findBy(Task, { parentTaskId: moduleId });
  const lines = await manager.findBy(GoalLine, { taskId: moduleId });
  const needs = await manager.findBy(GoalNeed, { taskId: moduleId });
  const value = [
    byId(steps).map((s) => [s.id, s.title, s.goalStage, s.jobSteps, s.jobStepAt, s.heldByRunId, s.afterIds, s.touches]),
    byId(lines).map((line) => [line.id, line.position, line.text, line.done, line.proof]),
    byId(needs).map((need) => [need.id, need.state]),
    byId(rows).map((row) => [row.id, row.stage, row.parentTaskId ?? null, row.afterIds ?? []]),
    byId(moved).map((line) => [line.id, line.taskId, line.position]),
  ];
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
