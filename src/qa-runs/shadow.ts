import { randomUUID } from 'node:crypto';
import { BadRequestException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { isUUID } from 'class-validator';
import { shadowChecks } from '../workflows/impact';
import type { WorkflowRevision } from '../workflows/workflow.entity';
import type { VerificationPolicy } from './verification-policy';
import { safeRead, shadowDiagnosis } from './diagnosis';

export type ShadowScope = { planRevision: string; environment: string; build: string; dataVersion: string };
type Target = ShadowScope & {
  projectId: string; taskId: string; outcomeId: string; fingerprint: string; workflowId: string;
  revisionId: string; stepId: string; branchId: string; persona: string; scenario?: string; profile?: string;
};
// Only the server inventory can supply a read-only, isolated observer. No worker lease,
// browser credentials, task service, event stream or reporting capability crosses this boundary.
export type ShadowBinding = ShadowScope & {
  widerApproved?: boolean;
  observe(target: Readonly<Target>): Promise<Target & Parameters<typeof shadowDiagnosis>[2] & {
    elapsedMs: number; before?: string; after?: string;
  }>;
};
type Input = Awaited<ReturnType<VerificationPolicy['shadowPlan']>>;
type Run = Awaited<ReturnType<typeof record>>;
const records = new WeakMap<object, Run>();

async function record({ plan, environment, grant }: Input, resolve: (ids: string[]) => Promise<WorkflowRevision[]>) {
  const { projectId, taskId } = plan;
  const scope = { projectId, taskId, planRevision: plan.revision, environment: environment.id,
    build: environment.deployedBuild, dataVersion: grant.dataVersion };
  const outcomes = shadowChecks(plan, grant.widerApproved);
  const results = await Promise.all(outcomes.map(async ({ outcomeId, checks }) => {
    const findings = await Promise.all(checks.map(async ({ check, selected }) => {
      const { fingerprint, workflowId, revisionId, stepId, branchId, persona, scenario, profile } = check;
      const identity = { outcomeId, fingerprint, workflowId, revisionId, stepId, branchId, persona, scenario, profile };
      const gap = (classification: string) => ({ ...identity, classification, elapsedMs: 0 });
      if (!selected) return gap(check.state === 'reuse' ? 'outside-impact' : check.state);
      if (check.environment !== scope.environment || check.build !== scope.build) return gap('environment');
      if (!workflowId || !revisionId || !stepId || !branchId || !persona)
        return gap('unsupported');
      if (!environment.grants.some(g => g.accountId === persona && g.workflowId === workflowId &&
          g.origin === environment.origins[0] && g.operations.includes('navigate'))) return gap('blocked');
      const target: Target = { ...scope, outcomeId, fingerprint, workflowId, revisionId, stepId, branchId, persona,
        scenario, profile };
      const [revision] = await resolve([revisionId]).catch(error => {
        if (error instanceof NotFoundException) return [];
        throw error;
      });
      const draft = revision?.draft;
      const step = draft?.steps.find(s => s.id === stepId);
      if (!step || revision.id !== revisionId || revision.projectId !== projectId || revision.workflowId !== workflowId ||
          draft.environmentRef !== scope.environment || !draft.personaRefs.includes(persona)) return gap('stale-expectation');
      if (!safeRead(step.action, step.sideEffects) || step.checkpoint === 'manual' || step.requiresAi)
        return gap('blocked');
      const sample = await grant.observe(Object.freeze(target)).catch(error => {
        if (error instanceof ServiceUnavailableException) return null;
        throw error;
      });
      if (sample === null) return gap('environment');
      if (!sample || Object.entries(target).some(([k, value]) => sample[k as keyof Target] !== value) ||
          !Number.isSafeInteger(sample.elapsedMs) || sample.elapsedMs < 0 ||
          !check.evidence?.every(k => isUUID(sample[k]))) return gap('ambiguous');
      return { ...identity, ...shadowDiagnosis(step, draft.expectedFailure, sample), elapsedMs: sample.elapsedMs,
        before: isUUID(sample.before) ? sample.before : undefined, after: isUUID(sample.after) ? sample.after : undefined };
    }));
    const complete = findings.length && findings.every(f => ['passed', 'product', 'negative-control'].includes(f.classification));
    const verdict = !complete ? 'unresolved' : findings.some(f => f.classification === 'product') ? 'fail' : 'pass';
    return { outcomeId, checks: findings, verdict };
  }));
  return { ...scope, commit: plan.commit, results };
}

export async function executeShadow(input: Input, resolve: (ids: string[]) => Promise<WorkflowRevision[]>) {
  const handle = Object.freeze({ id: randomUUID() });
  records.set(handle, await record(input, resolve));
  return handle;
}

export function recordedShadow(handle: Awaited<ReturnType<typeof executeShadow>>) {
  const run = records.get(handle);
  if (!run) throw new BadRequestException('Missing automated verdict');
  return structuredClone(run);
}
