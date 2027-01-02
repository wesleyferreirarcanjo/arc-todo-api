// Which job an agent gets next. No database access here.
import type { Task } from '../tasks/task.entity';

export const HOLD_MS = 10 * 60_000;
export const STOPPED_REASON = 'Stopped by the person';

export type JobRow = Pick<Task, 'id' | 'goalStage' | 'touches' | 'heldByRunId' | 'heldUntil' | 'afterIds' | 'jobRules'>;
export type NoJob = 'stopped' | 'waits' | 'needs_check' | 'all_held' | 'step_waits' | 'touches' | 'rule_held';

export function isHeld(row: Pick<Task, 'heldByRunId' | 'heldUntil'>, now: Date): boolean {
  return !!row.heldByRunId && !!row.heldUntil && row.heldUntil > now;
}

export function meets(a: string[], b: string[]): boolean {
  return a.some((item) => b.includes(item));
}

/** A goal's place in the order of rule owners. */
export type Claimant = { number: number; startedAt: Date | null; running: boolean };
/** A step of another unfinished goal that names rules; `running` is false for a stopped goal. */
export type RuleStep = Claimant & { rules: string[]; held: boolean };

/** The earlier start, then the lower number: a total order, so two goals never wait for each other. */
function before(a: Claimant, b: Claimant): boolean {
  const [x, y] = [a.startedAt?.getTime() ?? Infinity, b.startedAt?.getTime() ?? Infinity];
  return x === y ? a.number < b.number : x < y;
}

/**
 * The rules `mine` may not change now, each with the number of the goal that has it: the running goal that
 * started first owns a rule, and a held step keeps it. A goal not running yet comes after every running one.
 */
export function takenRules(mine: Claimant, steps: RuleStep[]): Map<string, number> {
  const taken = new Map<string, number>();
  for (const step of [...steps].sort((a, b) => (before(a, b) ? -1 : 1))) {
    if (!step.held && !(step.running && (!mine.running || before(step, mine)))) continue;
    for (const rule of step.rules) if (!taken.has(rule)) taken.set(rule, step.number);
  }
  return taken;
}

/**
 * The first waiting job, in order, that nobody holds, whose `after` is finished, that touches nothing a held
 * job touches and names no rule in `heldRules`. `all` are the goal's jobs, when `jobs` is only part of them.
 */
export function nextJob<T extends JobRow>(
  goal: { stopped: boolean; waitsFor: string[] },
  jobs: T[],
  heldTouches: string[],
  now: Date,
  all: JobRow[] = jobs,
  heldRules: string[] = [],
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
  const apart = ready.filter((job) => !meets(job.touches ?? [], heldTouches));
  if (!apart.length) return 'touches';
  return apart.find((job) => !meets(job.jobRules ?? [], heldRules)) ?? 'rule_held';
}

// ponytail: runnable self-check via npm run test:goal-jobs
if (require.main === module) {
  const assert: typeof import('node:assert/strict') = require('node:assert/strict');
  const now = new Date('2026-12-31T12:00:00Z');
  const later = new Date(now.getTime() + HOLD_MS);
  const earlier = new Date(now.getTime() - 1);
  const job = (id: string, over: Partial<JobRow> = {}): JobRow => ({
    id, goalStage: 'backlog', touches: [], heldByRunId: null, heldUntil: null, afterIds: [], jobRules: [], ...over,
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

  // Rules: the goal's other step is given, and `rule_held` when nothing else is left.
  const ruled = (jobs: JobRow[]) => {
    const found = nextJob(goal, jobs, [], now, jobs, ['BR-A-1']);
    return typeof found === 'string' ? found : found.id;
  };
  assert.equal(ruled([job('a', { jobRules: ['BR-A-1'] }), job('b')]), 'b');
  assert.equal(ruled([job('a', { jobRules: ['BR-A-1'] })]), 'rule_held');
  const at = (number: number, minute: number | null, running = true): Claimant =>
    ({ number, running, startedAt: minute === null ? null : new Date(now.getTime() + minute * 60_000) });
  const step = (who: Claimant, rules: string[], held = false): RuleStep => ({ ...who, rules, held });
  const blocked = (mine: Claimant, ...steps: RuleStep[]) => [...takenRules(mine, steps)];
  assert.deepEqual(blocked(at(2, 2), step(at(1, 1), ['x'])), [['x', 1]]);
  assert.deepEqual(blocked(at(1, 1), step(at(2, 2), ['x'])), []);
  // Crosswise: each names both rules, and only the one that started later waits.
  assert.deepEqual(blocked(at(1, 1), step(at(2, 2), ['y', 'x'])), []);
  assert.deepEqual(blocked(at(2, 2), step(at(1, 1), ['x', 'y'])).length, 2);
  // Same moment or no start kept: the lower number first.
  assert.deepEqual([blocked(at(2, null), step(at(1, null), ['x'])).length, blocked(at(1, null), step(at(2, null), ['x'])).length], [1, 0]);
  // A goal not running yet comes after every running one; a stopped one owns nothing unless a step of it is held.
  assert.deepEqual(blocked(at(1, 1, false), step(at(2, 2), ['x'])), [['x', 2]]);
  assert.deepEqual(blocked(at(2, 2), step(at(1, 1, false), ['x'])), []);
  assert.deepEqual(blocked(at(1, 1), step(at(2, 2), ['x'], true)), [['x', 2]]);
  console.log('goal jobs: ok');
}
