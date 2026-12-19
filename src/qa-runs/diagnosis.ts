import type { Evaluation } from './clef';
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
