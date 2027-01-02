// Rows to the shapes the goal routes answer with. No database access here.
import type { Task } from '../tasks/task.entity';
import { formatTaskDisplayId } from '../common/utils/acronym.util';
import type { GoalLine, LineProof } from './goal-line.entity';
import type { GoalLink } from './goal-links.service';
import type { GoalNeed } from './goal-need.entity';
import type { GoalNote } from './goal-note.entity';
import type { AgentModels } from './agent-models.util';
import type { GoalKind } from './dto/goal.dto';
import { HOLD_MS } from './goal-jobs.util';
import type { GoalStage, Place, Size } from './goal-stage.util';
import type { SystemRule } from './system-rule.entity';

export type NeedKind = 'decide' | 'approve';

export type GoalCard = {
  id: string;
  displayId: string;
  title: string;
  kind: GoalKind;
  foundBy?: 'person' | 'ai';
  projectId: string;
  systemId: string | null;
  featureId: string | null;
  stage: GoalStage;
  place: Place | null;
  size: Size | null;
  position: number | null;
  addedBy: 'person' | 'ai';
  suggestion: Task['goalSuggestion'];
  stopped: boolean;
  need: { id: string; kind: NeedKind; question: string } | null;
  jobs: { done: number; total: number };
  /** Only while it runs: the steps of the job at work, and when its agent was last heard. */
  work?: { steps: { done: number; total: number } | null; heardAt: string | null };
  lines: { done: number; total: number };
  /** Display ids not done yet. */
  waitsFor: string[];
  canStart: boolean;
  /** Why a running goal is not done, when the agents cannot show it. */
  reason?: string;
  /** An agent took it in a batch and no job of it is held yet. */
  queued?: true;
  /** The newest discussion page that names it and is not closed. */
  discussionId?: string;
  /** Questions of that page still open: 0 when all are answered, absent when it asks nothing. */
  toAnswer?: number;
  /** The design page to open for it: one that waits for a review, else the newest. */
  design?: { url: string; toReview: boolean };
};

export type Job = {
  id: string;
  displayId: string;
  title: string;
  state: 'waiting' | 'working' | 'done';
  steps: string[];
  stepAt: number | null;
  touches: string[];
  /** Numbers of the steps it waits for that are not done. */
  waitsFor: string[];
  /** Ids of the written rules it will change. */
  rules: string[];
  /** Only while it waits for a rule another goal is changing. */
  ruleWait?: { rule: string; goal: string };
  /** Set while an agent run holds the job. */
  runId?: string;
  /** The texts of a step that was a card of its own before. */
  card?: {
    objective: string;
    limits: string[];
    overview: string | null;
    plan: string | null;
    testSteps: string | null;
    hasComments: boolean;
    hasEvidence: boolean;
  };
};

export type Line = {
  id: string;
  position: number;
  text: string;
  done: boolean;
  proof: LineProof | null;
  source: 'goal' | 'import';
};

export type Need = {
  id: string;
  kind: NeedKind;
  state: GoalNeed['state'];
  body: Record<string, unknown>;
  answer: Record<string, unknown> | null;
  askedBy: string;
  answeredById: string | null;
  createdAt: string;
  answeredAt: string | null;
};

export type Note = {
  id: string;
  kind: Exclude<GoalNote['kind'], 'learned'>;
  agent: string;
  body: Record<string, unknown>;
  createdAt: string;
};

/** A fact about the project's written rules, and what the second check said of it. */
export type Learned = {
  id: string;
  op: 'add' | 'change' | 'remove';
  rule: string | null;
  page: string | null;
  code: string | null;
  before: string | null;
  text: string;
  proof: string;
  state: 'unchecked' | 'checked' | 'refused';
  why: string | null;
  by: string;
  createdAt: string;
};

export type Rule = {
  id: string;
  projectId: string;
  systemId: string | null;
  text: string;
  needId: string | null;
  active: boolean;
  createdAt: string;
};

export type Goal = Omit<GoalCard, 'jobs' | 'lines'> & {
  objective: string;
  limits: string[];
  /** Agents planned to work on it at once. */
  agents: number | null;
  /** What the helpers of this person in this project run on. */
  agentModels: Required<AgentModels>;
  lines: Line[];
  jobs: Job[];
  needs: Need[];
  notes: Note[];
  /** `owner` is `person`, `lead` or a step's number. */
  agreement: { text: string; owner: string }[];
  learned: Learned[];
  rules: Rule[];
  links: GoalLink[];
  old: {
    overview: string | null;
    plan: string | null;
    testSteps: string | null;
    hasComments: boolean;
    hasEvidence: boolean;
    cameFromCard: boolean;
  };
};

export type CardContext = {
  acronym: string;
  /** Child rows of the goal. */
  jobs: Task[];
  lines: { done: boolean }[];
  /** Oldest first. */
  needs: GoalNeed[];
  /** Display ids of the goals it waits for that are not done. */
  waitsFor: string[];
};

function toWork(jobs: Task[]): GoalCard['work'] {
  const held = (job: Task) => job.heldUntil?.getTime() ?? 0;
  const left = jobs.filter((job) => job.goalStage !== 'done');
  const working = left.filter((job) => job.goalStage === 'running').sort((a, b) => held(b) - held(a));
  // Between two jobs the next one is shown.
  const job = working[0] ?? left.sort((a, b) => a.taskNumber - b.taskNumber)[0];
  return {
    steps: job?.jobSteps?.length ? { done: job.jobStepAt ?? 0, total: job.jobSteps.length } : null,
    // Each report and heartbeat moves the hold, so its end tells when that was.
    heardAt: job && held(job) ? new Date(held(job) - HOLD_MS).toISOString() : null,
  };
}

export function toGoalCard(task: Task, context: CardContext): GoalCard {
  const open = context.needs.find((need) => need.state === 'open');
  return {
    id: task.id,
    displayId: formatTaskDisplayId(context.acronym, task.taskNumber),
    title: task.title,
    kind: task.isBug ? 'bug' : (task.goalKind ?? 'goal'),
    ...(task.isBug && { foundBy: task.addedBy }),
    projectId: task.projectId,
    systemId: task.systemId,
    featureId: task.featureId,
    stage: task.goalStage,
    place: task.goalPlace,
    size: task.goalSize,
    position: task.goalPosition,
    addedBy: task.addedBy,
    suggestion: task.goalSuggestion,
    stopped: task.stopped,
    need: open
      ? { id: open.id, kind: open.kind, question: String(open.body[open.kind === 'decide' ? 'question' : 'ask'] ?? '') }
      : null,
    jobs: { done: context.jobs.filter((job) => job.goalStage === 'done').length, total: context.jobs.length },
    ...(task.goalStage === 'running' && { work: toWork(context.jobs) }),
    lines: { done: context.lines.filter((line) => line.done).length, total: context.lines.length },
    waitsFor: context.waitsFor,
    ...(task.goalStage === 'running' && !open && context.jobs.length > 0 &&
      context.jobs.every((job) => job.goalStage === 'done') && { reason: 'Waiting for a second check' }),
    canStart: task.goalStage === 'ready' && !open && context.waitsFor.length === 0,
  };
}

/** `siblings` are the goal's jobs, among them the ones this job waits for. */
/** Ids of the rows that have comments and pictures. */
export type Attachments = { comments: Set<string>; evidence: Set<string> };

/** What a step kept from the time it was a card of its own. Undefined when there is nothing. */
function cardOf(task: Task, attached?: Attachments): Job['card'] {
  const card = {
    objective: task.goalObjective ?? '',
    limits: task.goalLimits ?? [],
    overview: task.businessDescription ?? task.description ?? null,
    plan: task.planCodeDescription ?? null,
    testSteps: task.testDescription ?? null,
    hasComments: !!attached?.comments.has(task.id),
    hasEvidence: !!attached?.evidence.has(task.id),
  };
  const any = card.objective || card.limits.length || card.overview || card.plan || card.testSteps || card.hasComments || card.hasEvidence;
  return any ? card : undefined;
}

/** `taken` are the rules other goals have now, each with that goal's number. */
export function toJob(
  task: Task,
  acronym: string,
  siblings: Task[] = [],
  attached?: Attachments,
  now = new Date(),
  taken?: Map<string, number>,
): Job {
  const card = cardOf(task, attached);
  const held = !!task.heldByRunId && !!task.heldUntil && task.heldUntil > now;
  const rule = task.goalStage !== 'done' && !held ? task.jobRules?.find((id) => taken?.has(id)) : undefined;
  return {
    id: task.id,
    displayId: formatTaskDisplayId(acronym, task.taskNumber),
    title: task.title,
    state: task.goalStage === 'done' ? 'done' : task.goalStage === 'running' ? 'working' : 'waiting',
    steps: task.jobSteps,
    stepAt: task.jobStepAt,
    touches: task.touches ?? [],
    waitsFor: siblings
      .filter((other) => other.goalStage !== 'done' && task.afterIds?.includes(other.id))
      .map((other) => formatTaskDisplayId(acronym, other.taskNumber)),
    rules: task.jobRules ?? [],
    ...(rule && { ruleWait: { rule, goal: formatTaskDisplayId(acronym, taken!.get(rule)!) } }),
    ...(held && { runId: task.heldByRunId! }),
    ...(card && { card }),
  };
}

function toLearned(note: GoalNote): Learned {
  const body = note.body as Partial<Learned>;
  return {
    id: note.id,
    op: body.op!,
    rule: body.rule ?? null,
    page: body.page ?? null,
    code: body.code ?? null,
    before: body.before ?? null,
    text: body.text!,
    proof: body.proof!,
    state: body.state!,
    why: body.why ?? null,
    by: note.agent ?? '',
    createdAt: note.createdAt.toISOString(),
  };
}

export function toGoal(
  task: Task,
  context: Omit<CardContext, 'lines'> & {
    lines: GoalLine[];
    notes: GoalNote[];
    rules: SystemRule[];
    links: GoalLink[];
    attached?: Attachments;
    taken?: Map<string, number>;
    hasComments: boolean;
    hasEvidence: boolean;
  },
): Omit<Goal, 'agentModels'> {
  const overview = task.businessDescription ?? task.description;
  return {
    ...toGoalCard(task, context),
    objective: task.goalObjective ?? '',
    limits: task.goalLimits,
    agents: task.goalAgents ?? null,
    lines: context.lines.map(({ id, position, text, done, proof, source }) => ({ id, position, text, done, proof, source })),
    jobs: context.jobs.map((job) => toJob(job, context.acronym, context.jobs, context.attached, undefined, context.taken)),
    needs: context.needs.map((need) => ({
      id: need.id,
      kind: need.kind,
      state: need.state,
      body: need.body,
      answer: need.answer,
      askedBy: need.askedBy ?? '',
      answeredById: need.answeredById,
      createdAt: need.createdAt.toISOString(),
      answeredAt: need.answeredAt?.toISOString() ?? null,
    })),
    notes: context.notes.flatMap((note) => note.kind === 'learned' ? [] : [{
      id: note.id,
      kind: note.kind,
      agent: note.agent ?? '',
      body: note.body,
      createdAt: note.createdAt.toISOString(),
    }]),
    agreement: (task.goalAgreement ?? []).map(({ text, owner }) => {
      if (owner === 'person' || owner === 'lead') return { text, owner };
      const step = context.jobs.find((job) => job.id === owner);
      // A step that was deleted leaves its points to the lead.
      return { text, owner: step ? formatTaskDisplayId(context.acronym, step.taskNumber) : 'lead' };
    }),
    learned: context.notes.filter((note) => note.kind === 'learned').map(toLearned),
    rules: context.rules.map((rule) => ({
      id: rule.id,
      projectId: rule.projectId,
      systemId: rule.systemId,
      text: rule.text,
      needId: rule.needId,
      active: rule.active,
      createdAt: rule.createdAt.toISOString(),
    })),
    links: context.links,
    old: {
      overview,
      plan: task.planCodeDescription,
      testSteps: task.testDescription,
      hasComments: context.hasComments,
      hasEvidence: context.hasEvidence,
      cameFromCard: !!(overview || task.planCodeDescription || task.testDescription),
    },
  };
}

if (require.main === module) {
  const assert: typeof import('node:assert/strict') = require('node:assert/strict');
  const task = (over: Partial<Task>) =>
    ({ id: 'a', taskNumber: 7, goalStage: 'ready', isBug: false, addedBy: 'person', ...over }) as Task;
  const context: CardContext = { acronym: 'arc', jobs: [], lines: [], needs: [], waitsFor: [] };
  const need = (state: GoalNeed['state']) =>
    ({ id: 'n', kind: 'approve', state, body: { ask: 'Look?' } }) as unknown as GoalNeed;

  assert.equal(toGoalCard(task({}), context).canStart, true);
  assert.equal(toGoalCard(task({}), context).displayId, '#arc-7');
  const kindOf = (over: Partial<Task>) => toGoalCard(task(over), context).kind;
  assert.deepEqual(
    [kindOf({ isBug: true, goalKind: 'design' }), kindOf({ goalKind: 'design' }), kindOf({ goalKind: null })],
    ['bug', 'design', 'goal'],
  );
  assert.deepEqual(
    [toGoalCard(task({ isBug: true }), context).foundBy, toGoalCard(task({ goalKind: 'feature' }), context).foundBy],
    ['person', undefined],
  );
  assert.equal(toGoalCard(task({ goalStage: 'backlog' }), context).canStart, false);
  assert.equal(toGoalCard(task({}), { ...context, waitsFor: ['#arc-1'] }).canStart, false);
  const asked = toGoalCard(task({}), { ...context, needs: [need('open')] });
  assert.deepEqual([asked.canStart, asked.need], [false, { id: 'n', kind: 'approve', question: 'Look?' }]);
  assert.equal(toGoalCard(task({}), { ...context, needs: [need('answered')] }).need, null);
  assert.deepEqual(
    (['backlog', 'discuss', 'ready', 'running', 'done'] as GoalStage[]).map((goalStage) => toJob(task({ goalStage }), 'arc').state),
    ['waiting', 'waiting', 'waiting', 'working', 'done'],
  );
  const job = (over: Partial<Task>) => task({ goalStage: 'backlog', jobSteps: ['a', 'b', 'c'], jobStepAt: null, ...over });
  const work = (...jobs: Task[]) => toGoalCard(task({ goalStage: 'running' }), { ...context, jobs }).work;
  const heldUntil = new Date('2027-01-01T10:10:00Z');
  assert.deepEqual(work(job({ goalStage: 'done' }), job({ taskNumber: 9 }), job({ goalStage: 'running', jobStepAt: 2, heldUntil })), {
    steps: { done: 2, total: 3 }, heardAt: '2027-01-01T10:00:00.000Z',
  });
  assert.deepEqual(work(job({ taskNumber: 9, jobSteps: [] }), job({ taskNumber: 8 })), { steps: { done: 0, total: 3 }, heardAt: null });
  assert.deepEqual(work(job({ goalStage: 'done' })), { steps: null, heardAt: null });
  assert.equal(toGoalCard(task({}), { ...context, jobs: [job({})] }).work, undefined);
  const steps = [job({ id: 'x', goalStage: 'done' }), job({ id: 'y', taskNumber: 9 })];
  const waiting = toJob(job({ afterIds: ['x', 'y', 'gone'], touches: ['api'] }), 'arc', steps);
  assert.deepEqual([waiting.touches, waiting.waitsFor], [['api'], ['#arc-9']]);
  assert.equal(toJob(task({}), 'arc').card, undefined);
  const grouped = toJob(task({ goalObjective: 'Read news', goalLimits: ['No new menu'] }), 'arc', [], {
    comments: new Set(['a']), evidence: new Set(),
  }).card;
  assert.deepEqual([grouped?.objective, grouped?.limits, grouped?.hasComments, grouped?.hasEvidence], ['Read news', ['No new menu'], true, false]);
  console.log('goal view: ok');
}
