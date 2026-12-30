import type { WorkflowDraft } from '../workflows/workflow.entity';
import type { Branch } from './run-state';
import type { Evaluation } from './clef';
import { observedText } from '../workflows/revisions';

export function shadowDiagnosis(step: WorkflowDraft['steps'][number], pin: Pin,
  sample: { observed: string; issue?: 'missing-fixture' | 'environment' | 'stale-expectation' | 'ambiguous' }) {
  const expected = step.outcome.expected.filter(observedText);
  const observed = observedText(sample.observed) ? sample.observed : '[masked]';
  const result = (classification: string) => ({ classification, expected, observed });
  if (sample.issue !== undefined)
    return result(['missing-fixture', 'environment', 'stale-expectation'].includes(sample.issue) ? sample.issue : 'ambiguous');
  if (observed === '[masked]') return result('ambiguous');
  const matches = (value: string) => value === observed || value === 'HTTP ' + observed;
  const pass = expected.some(matches);
  if (pin) {
    const control = pin.stepId === step.id && !pass && (pin.observedValue ?? 'missing') === observed &&
      (pin.errorCode !== 'api-check' || /^[1-5]\d\d$/.test(observed));
    return result(control ? 'negative-control' : 'ambiguous');
  }
  const fail = step.outcome.forbidden.some(matches);
  return result(pass === fail ? 'ambiguous' : pass ? 'passed' : 'product');
}
type Pin = WorkflowDraft['expectedFailure'];
export type Verdict = 'matched' | 'unexpected-pass' | 'wrong-failure' | 'inconclusive';
export type Comparison = {
  errorCode: NonNullable<Pin>['errorCode'];
  expected: string;
  observed: string;
  httpStatus?: number;
  locator?: 'missing' | 'found' | 'hidden' | 'ambiguous';
  elapsedMs: number;
  deadlineMs: number;
  ready: boolean;
};

export function comparisonFor(
  raw: Comparison | undefined,
  step: WorkflowDraft['steps'][number],
  pin: Pin,
  geometry?: { width: number; height: number },
): Comparison | undefined {
  if (!raw || !step.outcome) return;
  const { errorCode, expected, observed, elapsedMs, deadlineMs, httpStatus, locator } = raw;
  if (
    !['api-check', 'text', 'missing'].includes(errorCode) ||
    typeof expected !== 'string' || typeof observed !== 'string' ||
    !Number.isSafeInteger(elapsedMs) || elapsedMs < 0 || elapsedMs > 86400000 ||
    deadlineMs !== step.outcome.deadlineMs ||
    (locator !== undefined && !['missing', 'found', 'hidden', 'ambiguous'].includes(locator))
  ) return;
  // Never retain arbitrary response bodies or DOM text. Only echo reviewed values.
  const mask = (value: string) =>
    value.length <= 120 && value.trim() &&
    !/(?:password|passwd|secret|token|api[_-]?key|authorization|bearer|[a-z0-9_-]{32}|@|:\/\/)/i.test(value) &&
    (step.outcome.expected.includes(value) || step.preconditions?.includes(value) ||
      value === pin?.observedValue || /^Version \d+\.\d+\.\d+$/.test(value))
      ? value : '[masked]';
  const http = errorCode === 'api-check';
  if (http && (!Number.isInteger(httpStatus) || String(httpStatus) !== observed ||
    !/^[1-5]\d\d$/.test(observed) || !/^[1-5]\d\d$/.test(expected))) return;
  const actual = http || (observed === 'missing' && errorCode === 'missing') ? observed : mask(observed);
  const target = http ? expected : mask(expected);
  const ready = raw.ready === true && !!geometry &&
    [geometry.width, geometry.height].every((n) => Number.isInteger(n) && n > 0 && n <= 4096) &&
    step.outcome.expected.some((v) => v === expected || (http && v === 'HTTP ' + expected)) &&
    target !== '[masked]' && actual !== '[masked]' && target !== actual &&
    (http || (errorCode === 'text' ? locator === 'found' :
      locator === 'missing' && observed === 'missing' && elapsedMs >= deadlineMs));
  return {
    errorCode, expected: target, observed: actual, elapsedMs, deadlineMs, ready,
    ...(http ? { httpStatus } : { locator }),
  };
}

export function recordVerdict(branch: Branch, pin: Pin) {
  if (!pin || !['passed', 'failed', 'uncertain', 'reset-failed', 'stopped', 'budget'].includes(branch.status)) return;
  const attempt = branch.attempts.at(-1);
  const comparison = attempt?.comparison;
  let verdict: Verdict = 'inconclusive';
  if (branch.status === 'passed') verdict = 'unexpected-pass';
  else if (branch.status === 'failed' && attempt?.result === 'failed' &&
    attempt.action !== 'reset' && comparison?.ready &&
    attempt.observation?.errors.length === 1 &&
    attempt.observation.errors[0] === comparison.errorCode) {
    verdict = pin.stepId === attempt.stepId && pin.errorCode === comparison.errorCode &&
      (pin.observedValue ?? 'missing') === comparison.observed ? 'matched' : 'wrong-failure';
  }
  branch.verdict = verdict;
  if (attempt) attempt.verdict = verdict;
}

export const classifications = [
  'product',
  'workflow',
  'environment',
  'improvement',
  'unresolved',
] as const;
export type TechnicalProof = {
  revisionId: string;
  before: { role: string; purpose: string; destination: string; selectorHash: string };
  after: TechnicalProof['before'];
};
export function equivalent(revisionId: string, proof?: TechnicalProof) {
  if (!proof || proof.revisionId !== revisionId || !proof.before || !proof.after) return false;
  const { before, after } = proof;
  return (
    (['role', 'purpose', 'destination'] as const).every(
      (k) => typeof before[k] === 'string' && !!before[k].trim() && before[k] === after[k],
    ) &&
    [before, after].every(
      (t) => typeof t.selectorHash === 'string' && /^[a-f0-9]{64}$/.test(t.selectorHash),
    ) &&
    before.selectorHash !== after.selectorHash
  );
}
export type Diagnosis = {
  findingId: string;
  evidenceRef?: string;
  classification: (typeof classifications)[number] | 'recover';
  reason: string;
  technicalFix?: { baseRevisionId: string; proofRef: string; selectorHash: string };
};

export function diagnose(
  findingId: string,
  evidence: {
    result: string;
    action: string;
    errors?: string[];
    evaluation?: Evaluation;
  },
): Diagnosis {
  const { result, errors = [], evaluation } = evidence;
  const finding = (classification: Diagnosis['classification'], reason: string) => ({
    findingId,
    classification,
    reason,
  });
  if (result === 'uncertain') return finding('unresolved', 'uncertain-response');
  if (result === 'changed' || result === 'equivalent') return finding('workflow', 'changed-target');
  const environment = errors.find((e) =>
    ['blocked', 'denied', 'storage-full', 'expired'].includes(e),
  );
  if (environment) return finding('environment', environment);
  const failure = errors.find((e) =>
    ['hidden', 'clipped', 'disabled', 'text', 'viewport', 'occluded', 'api-check'].includes(e),
  );
  if (failure) return finding('product', failure);
  if (evaluation?.status === 'unavailable') return finding('unresolved', 'missing-evaluation');
  if (evaluation?.answers) {
    const { probabilities, page, layout } = evaluation.answers;
    if (page.choice !== 'match') return finding('unresolved', 'page-match');
    const [reason] = Object.entries(probabilities).sort((a, b) => b[1] - a[1])[0];
    if (evaluation.band === 'high') return finding('product', reason);
    if (layout < 2) return finding('improvement', 'layout');
    if (evaluation.band === 'review') return finding('unresolved', reason);
  }
  return finding('unresolved', errors.includes('unstable') ? 'unstable' : 'investigate');
}

export function safeRead(action: string, sideEffects?: string[]) {
  return ['assert', 'wait'].includes(action) && !sideEffects?.length;
}
