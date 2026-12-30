import { isUUID } from 'class-validator';
import type { EntityManager } from 'typeorm';
import { QaEnvironment } from '../qa-runs/environment.entity';
import { verificationCoverage, VerificationPlan, VerificationVisit } from './verification-plan';
import type { Completion } from './verification-journal';

// The trusted inventory supplies only current, approved observations and assigned reviewers.
// A fix must identify the original failed check plus the complete affected regression set.
export type Transition = {
  enrolled: boolean; epoch: number; version: string; planRevision: string; runId: string;
  environment: string; build: string;
  reviews: { fingerprint: string; reviewerId: string; exceptionId: string;
    answer?: { actorId: string; result: 'confirmed' | 'issue' | 'change'; evidenceId: string } }[];
  results: { fingerprint: string; observed: string; negative?: string;
    classification: 'passed' | 'product' | 'workflow' | 'blocked' }[];
  fix: null | { authorized: boolean; previousRunId: string; previousBuild: string;
    failed: string; impacted: string[] };
};

export async function decideTransition(tx: EntityManager, plan: VerificationPlan, visits: VerificationVisit[],
  approval: Transition | undefined, proof: Completion, epoch: number, version: string) {
  const hold = (reason: string) => ({ action: 'hold' as const, reason });
  if (!approval || approval.enrolled !== true || approval.epoch !== epoch || approval.version !== version ||
      approval.runId !== proof.runId || approval.planRevision !== plan.revision || plan.revision !== proof.planRevision ||
      !isUUID(approval.environment) || approval.build !== proof.build || plan.commit !== proof.build ||
      !plan.outcomes.length || !proof.evidenceIds.length) return hold('scope');
  const env = await tx.findOne(QaEnvironment, {
    where: { id: approval.environment, projectId: plan.projectId }, lock: { mode: 'pessimistic_read' },
  });
  if (env?.kind !== 'test' || !env.origins[0] || env.deployedBuild !== proof.build) return hold('environment');
  const { fix, results, reviews } = approval;
  const automated = plan.outcomes.flatMap(o => o.checks.filter(c => c.state === 'reuse'));
  if (!automated.length || results.length !== automated.length || visits.length !== automated.length ||
      new Set(automated.map(c => c.fingerprint)).size !== automated.length) return hold('coverage');
  if (fix !== null && (!fix || fix.authorized !== true || !isUUID(fix.previousRunId) ||
      fix.previousRunId === proof.runId || !fix.previousBuild || fix.previousBuild === proof.build ||
      !automated.some(c => c.fingerprint === fix.failed) ||
      !fix.impacted.every(id => automated.some(c => c.fingerprint === id)) ||
      automated.some(c => c.affected && c.fingerprint !== fix.failed && !fix.impacted.includes(c.fingerprint))))
    return hold('retest');

  if (new Set(reviews.map(r => r.exceptionId)).size !== reviews.length ||
      reviews.some(r => !plan.outcomes.some(o =>
        o.checks.some(c => c.state === 'human' && c.fingerprint === r.fingerprint)))) return hold('reviewers');
  const pending = [];
  let finding;
  for (const outcome of plan.outcomes) {
    if (outcome.draft) return hold('coverage');
    for (const check of outcome.checks) {
      const { fingerprint } = check;
      if (check.state === 'inapplicable') continue;
      if (check.state === 'human') {
        const assigned = reviews.filter(r => r.fingerprint === fingerprint);
        if (!assigned.length || new Set(assigned.map(r => r.reviewerId)).size !== assigned.length)
          return hold('reviewers');
        for (const { reviewerId, exceptionId, answer } of assigned) {
          if (!isUUID(reviewerId) || !isUUID(exceptionId)) return hold('reviewers');
          if (!answer) pending.push({ reviewerId, exceptionId, fingerprint });
          else if (answer.actorId !== reviewerId || answer.result !== 'confirmed' ||
              !proof.evidenceIds.includes(answer.evidenceId)) return hold('human-decision');
        }
        continue;
      }
      const result = results.find(r => r.fingerprint === fingerprint);
      const visit = visits.find(v => v.fingerprint === fingerprint);
      if (check.state !== 'reuse' || !result || !visit || !result.observed?.trim() ||
          check.build !== proof.build || check.environment !== env.id ||
          visit.runId !== proof.runId || visit.currentBuild !== proof.build ||
          !env.grants.some(g => g.workflowId === check.workflowId && g.accountId === check.persona &&
            g.origin === env.origins[0] && g.operations.includes('navigate')) ||
          !check.evidence?.every(key => proof.evidenceIds.includes(visit[key]!))) return hold('evidence');
      if (result.classification === 'blocked') return hold('environment');
      if (result.classification === 'product' || result.classification === 'workflow') {
        if (visit.status !== 'failed' || visit.outcome !== 'failed' || result.negative !== undefined ||
            visit.verdict || visit.projectId !== plan.projectId || visit.taskId !== plan.taskId ||
            visit.buildRef !== check.build || visit.environment !== check.environment ||
            visit.revisionId !== check.revisionId || visit.stepId !== check.stepId ||
            visit.persona !== check.persona || visit.branchId !== check.branchId ||
            visit.scenario !== check.scenario || visit.profile !== check.profile ||
            result.observed !== outcome.forbidden || result.observed === outcome.expected ||
            visit.errors?.some(e => !['text', 'api-check'].includes(e))) return hold('ambiguous');
        finding ??= { classification: result.classification, fingerprint, outcomeId: outcome.id,
          expected: outcome.expected, observed: result.observed,
          workflowId: check.workflowId, persona: check.persona, stepId: check.stepId, branchId: check.branchId };
      } else if (result.classification !== 'passed' ||
          (result.negative !== undefined ? visit.verdict !== 'matched' || result.negative !== result.observed ||
            result.observed === outcome.expected
            : visit.verdict !== undefined || result.observed !== outcome.expected)) return hold('outcome');
    }
  }
  if (finding) return { action: 'finding' as const, finding };
  const coverage = verificationCoverage(plan, visits);
  if (coverage.gaps.some(g => g.reason !== 'human')) return hold('coverage');
  return pending.length ? { action: 'review' as const, pending } : { action: 'complete' as const };
}
