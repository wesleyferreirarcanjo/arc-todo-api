// Which job an agent gets next. No database access here.
import type { Task } from '../tasks/task.entity';

export const HOLD_MS = 10 * 60_000;
export const STOPPED_REASON = 'Stopped by the person';

export type JobRow = Pick<Task, 'id' | 'goalStage' | 'touches' | 'heldByRunId' | 'heldUntil'>;
export type NoJob = 'stopped' | 'waits' | 'needs_check' | 'all_held' | 'touches';

export function isHeld(row: Pick<Task, 'heldByRunId' | 'heldUntil'>, now: Date): boolean {
  return !!row.heldByRunId && !!row.heldUntil && row.heldUntil > now;
}

export function meets(a: string[], b: string[]): boolean {
  return a.some((item) => b.includes(item));
}

/** The first waiting job, in order, that nobody holds and that touches nothing a held job touches. */
export function nextJob<T extends JobRow>(
  goal: { stopped: boolean; waitsFor: string[] },
  jobs: T[],
  heldTouches: string[],
  now: Date,
): T | NoJob {
  if (goal.stopped) return 'stopped';
  if (goal.waitsFor.length) return 'waits';
  const open = jobs.filter((job) => job.goalStage !== 'done');
  if (!open.length) return 'needs_check';
  const free = open.filter((job) => !isHeld(job, now));
  if (!free.length) return 'all_held';
  return free.find((job) => !meets(job.touches ?? [], heldTouches)) ?? 'touches';
}

// ponytail: runnable self-check via npm run test:goal-jobs
if (require.main === module) {
  const assert: typeof import('node:assert/strict') = require('node:assert/strict');
  const now = new Date('2026-12-31T12:00:00Z');
  const later = new Date(now.getTime() + HOLD_MS);
  const earlier = new Date(now.getTime() - 1);
  const job = (id: string, over: Partial<JobRow> = {}): JobRow => ({
    id, goalStage: 'backlog', touches: [], heldByRunId: null, heldUntil: null, ...over,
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
  console.log('goal jobs: ok');
}
