import { isDeepStrictEqual } from 'node:util';
import { randomUUID } from 'node:crypto';
import type { Action } from '../qa-worker/dispatch';
import type { WorkflowDraft } from '../workflows/workflow.entity';
import type { RunState } from './runner';

type Step = WorkflowDraft['steps'][number];
type Branch = RunState['branches'][number];
export type Candidate = {
  id: string;
  revisionId: string;
  setupRef: string;
  path: { stepId: string; recipe: Action; forbidden: string[]; deadlineMs: number }[];
  replayRunId?: string;
  verifiedRunId?: string;
};

const fields = (obj: unknown, keys: string) =>
  !!obj &&
  typeof obj === 'object' &&
  !Array.isArray(obj) &&
  Object.keys(obj).every((k) => keys.split(' ').includes(k));
const safe = (v: unknown): v is string =>
  typeof v === 'string' &&
  v.length > 0 &&
  v.length <= 200 &&
  !/secret|token|bearer|password|authorization|api.?key|[\r\n@]|[A-Za-z0-9_-]{32}/i.test(v);
const endpoint = (v: string) => safe(v) && /^\/[\w/-]*$/.test(v);

// Only the worker's approved recipe can supply inputs and API checks.
export function validatedAction(step: Step, a?: Action): Action | undefined {
  if (
    !a ||
    !fields(
      a,
      'action target selector role name inputRef path expect waitMs nextStepId check beforeCheck effect',
    ) ||
    a.action !== step.action ||
    a.target !== step.target ||
    !safe(a.target) ||
    !fields(a.expect, 'selector text') ||
    !safe(a.expect?.selector) ||
    !safe(a.expect?.text) ||
    step.outcome.expected.length !== 1 ||
    a.expect.text !== step.outcome.expected[0] ||
    !step.outcome.forbidden.every(safe) ||
    step.outcome.deadlineMs > 10000 ||
    (a.selector !== undefined && a.selector !== step.target) ||
    ((a.role !== undefined || a.name !== undefined) &&
      (!['textbox', 'button', 'link', 'checkbox', 'combobox'].includes(a.role!) ||
        !safe(a.name) ||
        step.target !== a.role + ':' + a.name)) ||
    (a.action === 'navigate'
      ? !endpoint(a.path!) || a.path !== step.target
      : a.path !== undefined) ||
    (['fill', 'select'].includes(a.action)
      ? typeof a.inputRef !== 'string' || !/^QA_(INPUT|SECRET)_[A-Z0-9_]{1,64}$/.test(a.inputRef)
      : a.inputRef !== undefined) ||
    (a.waitMs !== undefined && (!Number.isInteger(a.waitMs) || a.waitMs < 0 || a.waitMs > 10000)) ||
    (a.nextStepId !== undefined && !safe(a.nextStepId))
  )
    return;
  for (const check of [a.beforeCheck, a.check]) {
    if (
      check !== undefined &&
      (!fields(check, 'path status body') ||
        !endpoint(check?.path) ||
        !Number.isInteger(check.status) ||
        check.status < 200 ||
        check.status >= 300 ||
        !safe(check.body))
    )
      return;
  }
  const effect = a.effect;
  if (
    effect !== undefined &&
    (!fields(effect, 'path operation method') ||
      !endpoint(effect?.path) ||
      !['submit', 'create'].includes(effect.operation) ||
      !['POST', 'PUT', 'PATCH'].includes(effect.method))
  )
    return;
  if (
    JSON.stringify(step.sideEffects) !== JSON.stringify(effect ? [effect.operation] : []) ||
    JSON.stringify(step.preconditions) !==
      JSON.stringify(
        a.beforeCheck
          ? ['GET ' + a.beforeCheck.path + ' ' + a.beforeCheck.status + ' ' + a.beforeCheck.body]
          : [],
      )
  )
    return;
  return a;
}

export function learn(state: RunState, b: Branch, actions?: unknown) {
  const path: Candidate['path'] = [];
  const blocked = (stepId: string, reason: string) => ({
    blockers: [{ stepId, reason }],
    candidate: undefined,
    steps: path.map((p) => p.stepId),
  });
  const rev = state.revision;
  if (!rev || state.options.browser !== 'remote' || state.options.mode !== 'assisted')
    return blocked(b.stepId, 'Use a guided remote workflow.');
  let next: string | undefined = rev.draft.entry;
  for (const a of b.attempts) {
    if (a.action === 'reset' || a.result === 'decision') continue;
    const step = rev.draft.steps.find((s) => s.id === a.stepId);
    if (!step || step.id !== next) return blocked(a.stepId, 'The path changed.');
    if (step.requiresAi) return blocked(step.id, 'AI decision required.');
    if (
      step.action === 'manual' ||
      step.checkpoint === 'manual' ||
      (step.sideEffects.length && state.options.supervision === 'supervised')
    )
      return blocked(step.id, 'Human checkpoint required.');
    const recipe = validatedAction(step, a.recipe);
    if (
      actions !== undefined &&
      (!Array.isArray(actions) || !isDeepStrictEqual(actions[path.length], recipe))
    )
      return blocked(step.id, 'The proposed action differs from the approved guided action.');
    if (
      a.result !== 'passed' ||
      !recipe ||
      (recipe.nextStepId && recipe.nextStepId !== a.nextStepId)
    )
      return blocked(step.id, 'A passing approved action with exact checks is required.');
    path.push({
      stepId: step.id,
      recipe,
      forbidden: step.outcome.forbidden,
      deadlineMs: step.outcome.deadlineMs,
    });
    next = a.nextStepId;
  }
  if (Array.isArray(actions) && actions.length !== path.length)
    return blocked(b.stepId, 'Unexpected actions after the guided path.');
  if (b.status !== 'passed' || path.at(-1)?.recipe.action !== 'pass')
    return blocked(b.stepId, 'Finish this path successfully.');
  const candidate: Candidate = b.candidate ?? {
    id: randomUUID(),
    revisionId: rev.id,
    setupRef: rev.draft.setupRef,
    path,
  };
  return { candidate, blockers: [], steps: path.map((p) => p.stepId) };
}

export function readiness(state: RunState) {
  const covered = new Set<string>();
  const branches = state.branches.map((b) => {
    const { steps, blockers } = learn(state, b);
    if (b.candidate) steps.forEach((id) => covered.add(id));
    return {
      branchId: b.id,
      persona: b.persona,
      steps,
      blockers,
      candidateRevision: b.candidate?.id,
      replayRunId: b.candidate?.replayRunId,
      coverage: b.candidate?.verifiedRunId ? 'verified' : b.candidate ? 'learned' : 'untested',
    };
  });
  return {
    revisionId: state.revision?.id,
    branches,
    uncovered: state.revision?.draft.steps.filter((s) => !covered.has(s.id)).map((s) => s.id) ?? [],
  };
}
