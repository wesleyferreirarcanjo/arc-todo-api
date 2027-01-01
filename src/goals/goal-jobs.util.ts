// Which job an agent gets next. No database access here.
import type { Task } from '../tasks/task.entity';

export const HOLD_MS = 10 * 60_000;
export const STOPPED_REASON = 'Stopped by the person';

export type JobRow = Pick<Task, 'id' | 'goalStage' | 'touches' | 'heldByRunId' | 'heldUntil' | 'afterIds'>;
export type NoJob = 'stopped' | 'waits' | 'needs_check' | 'all_held' | 'step_waits' | 'touches';

export function isHeld(row: Pick<Task, 'heldByRunId' | 'heldUntil'>, now: Date): boolean {
  return !!row.heldByRunId && !!row.heldUntil && row.heldUntil > now;
}

export function meets(a: string[], b: string[]): boolean {
  return a.some((item) => b.includes(item));
}

/**
 * The first waiting job, in order, that nobody holds, whose `after` is finished and that touches nothing a held
 * job touches. `all` are the goal's jobs, when `jobs` is only part of them.
 */
export function nextJob<T extends JobRow>(
  goal: { stopped: boolean; waitsFor: string[] },
  jobs: T[],
  heldTouches: string[],
  now: Date,
  all: JobRow[] = jobs,
): T | NoJob {
  if (goal.stopped) return 'stopped';
  if (goal.waitsFor.length) return 'waits';
  const open = jobs.filter((job) => job.goalStage !== 'done');
  if (!open.length) return 'needs_check';
  const free = open.filter((job) => !isHeld(job, now));
  if (!free.length) return 'all_held';
  const unfinished = new Set(all.filter((job) => job.goalStage !== 'done').map((job) => job.id));
  const ready = free.filter((job) => !(job.afterIds ?? []).some((id) => unfinished.has(id)));
  if (!ready.length) return 'step_waits';
  return ready.find((job) => !meets(job.touches ?? [], heldTouches)) ?? 'touches';
}

// ponytail: runnable self-check via npm run test:goal-jobs
if (require.main === module) {
  const assert: typeof import('node:assert/strict') = require('node:assert/strict');
  const now = new Date('2026-12-31T12:00:00Z');
  const later = new Date(now.getTime() + HOLD_MS);
  const earlier = new Date(now.getTime() - 1);
  const job = (id: string, over: Partial<JobRow> = {}): JobRow => ({
    id, goalStage: 'backlog', touches: [], heldByRunId: null, heldUntil: null, afterIds: [], ...over,
  });
  const goal = { stopped: false, waitsFor: [] as string[] };
  const pick = (jobs: JobRow[], held: string[] = [], g = goal) => {
    const found = nextJob(g, jobs, held, now);
    return typeof found === 'string' ? found : found.id;
  };
  const held = { heldByRunId: 'r', heldUntil: later };

  assert.equal(pick([job('a'), job('b')]), 'a');
  assert.equal(pick([job('a', { goalStage: 'done' }), job('b')]), 'b');
  assert.equal(pick([job('a', held), job('b')]), 'b');
  assert.equal(pick([job('a', { heldByRunId: 'r', heldUntil: earlier }), job('b')]), 'a');
  assert.equal(pick([job('a', { touches: ['api'] }), job('b', { touches: ['web'] })], ['api']), 'b');
  assert.equal(pick([job('a', { touches: ['api'] })], ['api']), 'touches');
  assert.equal(pick([job('a', held)]), 'all_held');
  assert.equal(pick([job('a', { goalStage: 'done' })]), 'needs_check');
  assert.equal(pick([job('a')], [], { ...goal, waitsFor: ['#arc-1'] }), 'waits');
  assert.equal(pick([job('a')], [], { ...goal, stopped: true }), 'stopped');
  const waits = job('b', { afterIds: ['a'] });
  assert.equal(pick([job('a', held), waits, job('c')]), 'c');
  assert.equal(pick([job('a', held), waits]), 'step_waits');
  assert.equal(pick([job('a', { goalStage: 'done' }), waits]), 'b');
  assert.equal(pick([job('a', { touches: ['api'] }), waits], ['api']), 'touches');
  // A step that was deleted is not waited for.
  assert.equal(pick([waits]), 'b');
  console.log('goal jobs: ok');
}
