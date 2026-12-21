export type Coverage =
  'untested' | 'unknown' | 'changed' | 'blocked' | 'failed' | 'fresh';

export interface Visit {
  projectId: string;
  revisionId: string;
  runId: string;
  order: number;
  branchId: string;
  stepId: string;
  persona: string;
  environment: string;
  buildRef: string;
  currentBuild?: string;
  sourceState?: string;
  resultState?: string;
  geometry?: { width: number; height: number; x?: number; y?: number };
  before?: string;
  after?: string;
  action: string;
  outcome: string;
  status: string;
  verdict?: string;
  errors: string[];
}

export function coverage(v: Visit, build?: string): Coverage {
  build ??= v.currentBuild;
  if (build && v.buildRef !== build) return 'changed';
  if (
    ['blocked', 'budget', 'uncertain', 'expired', 'stopped'].includes(
      v.status,
    ) ||
    v.errors?.some((e) =>
      ['blocked', 'denied', 'unapproved-or-expired'].includes(e),
    )
  )
    return 'blocked';
  if (v.verdict === 'matched') return v.before || v.after ? 'fresh' : 'unknown';
  if (
    v.verdict === 'unexpected-pass' ||
    v.status === 'failed' ||
    ['failed', 'retry', 'no-progress'].includes(v.outcome)
  )
    return 'failed';
  if (!v.before && !v.after) return 'unknown';
  return ['passed', 'equivalent'].includes(v.outcome) ? 'fresh' : 'unknown';
}

export function combine(a: Coverage, b: Coverage) {
  const priority = [
    'untested',
    'changed',
    'fresh',
    'unknown',
    'blocked',
    'failed',
  ];
  return priority.indexOf(a) > priority.indexOf(b) ? a : b;
}
