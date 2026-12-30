import { verificationEnabled } from '../qa-runs/verification-enabled';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { isUUID } from 'class-validator';
import { EntityManager } from 'typeorm';
import { coverage, Visit } from '../workflows/coverage';
import { importId } from '../workflows/import';
import type { VerificationInventory } from '../qa-runs/verification-policy';
import { evaluateEligibility } from './verification-eligibility';

export type AcceptanceOutcome = { key: string; expected: string; forbidden: string; manual: string };
type Target = {
  workflowId: string; revisionId: string; stepId: string; persona: string; branchId: string;
  environment: string; build: string; scenario?: string; profile?: string;
};
type Check = {
  kind: 'journey' | 'external' | 'volume' | 'audit' | 'design' | 'ux' | 'business';
  required: boolean; rationale: string;
} & Partial<Target> & { evidence?: ('before' | 'after')[] };
type Mapped = AcceptanceOutcome & {
  features: string[]; rules: string[]; contributors: string[]; requirementRevision: string; checks: Check[];
};
type Contribution = { id: string; implementation: string | null };
type PlanTask = { id: string; projectId: string; contributions: Contribution[] };
export type VerificationVisit = Visit & {
  taskId: string; fingerprint: string; scenario?: string; profile?: string;
};

// Server inventory joins reviewed manifest steps to published revisions and impact. Only
// current, authoritative observations belong here, never a history of superseded runs.
export type PlanImpact = {
  commit: string;
  outcomes: Mapped[];
  candidates: (Target & { available: boolean; affected: boolean })[];
  visits?: VerificationVisit[];
};

function acceptance(input: AcceptanceOutcome[]) {
  if (!Array.isArray(input) || input.length > 100 || input.some(item =>
    !item || typeof item.key !== 'string' || !/^[a-zA-Z0-9_.-]{1,80}$/.test(item.key) ||
    Object.keys(item).some(k => !['key', 'expected', 'forbidden', 'manual'].includes(k)) ||
    ![item.expected, item.forbidden, item.manual].every(s => typeof s === 'string' &&
      !!s.trim() && s.length <= 2048 && !s.includes('\0'))) ||
    new Set(input.map(item => item.key)).size !== input.length)
    throw new BadRequestException('Invalid acceptance outcomes');
  return input;
}

// JSONB may reorder object keys. Preserve list order while hashing stable field names.
function identity(taskId: string, value: unknown) {
  return importId(taskId, JSON.stringify(value, (_, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v), 1);
}

export function buildVerificationPlan(task: PlanTask, impact: PlanImpact, authored: AcceptanceOutcome[] = []) {
  const { id: taskId, projectId, contributions } = task;
  const { commit, candidates } = impact;
  const humanPrompts: { outcomeId: string; kind: string; prompt: string }[] = [];
  const mapped = new Map(impact.outcomes.map(o => [o.key, o]));
  if (mapped.size !== impact.outcomes.length) throw new BadRequestException('Duplicate outcome');
  for (const item of acceptance(authored)) {
    const source = mapped.get(item.key);
    if (source && source.expected === item.expected && source.forbidden === item.forbidden)
      mapped.set(item.key, { ...source, manual: item.manual });
    else mapped.set(item.key, { ...item, features: [], rules: [], contributors: [], requirementRevision: '', checks: [] });
  }
  const outcomes = [...mapped.values()].map(outcome => {
    const { key, expected, forbidden, manual, features, rules, contributors, requirementRevision } = outcome;
    acceptance([{ key, expected, forbidden, manual }]);
    const id = identity(taskId, ['outcome', key]);
    const links = contributions.filter(child => contributors.includes(child.id));
    const scope = { projectId, id, expected, forbidden, features, rules, requirementRevision, links };
    const checks = outcome.checks.map(check => {
      const { kind, required, rationale, evidence, scenario, profile } = check;
      const target = candidates.find(c => c.workflowId === check.workflowId && c.revisionId === check.revisionId &&
        c.stepId === check.stepId && c.persona === check.persona && c.branchId === check.branchId &&
        c.environment === check.environment && c.build === check.build && c.scenario === scenario && c.profile === profile);
      const human = ['design', 'ux', 'business'].includes(kind);
      const valid = !!rationale?.trim() && typeof required === 'boolean';
      const pinned = /^[a-f0-9]{40}$/.test(commit) && isUUID(check.revisionId) && isUUID(check.workflowId) &&
        [check.stepId, check.persona, check.branchId, check.environment, check.build, requirementRevision]
          .every(s => s?.trim()) && evidence?.length && evidence.every(e => ['before', 'after'].includes(e)) &&
        (kind !== 'external' || scenario?.trim()) && (kind !== 'volume' || profile?.trim()) &&
        links.length === contributors.length;
      const state = !valid ? 'invalid' : !required ? 'inapplicable' : human ? 'human' :
        !target || !pinned || !['journey', 'external', 'volume', 'audit'].includes(kind) ? 'draft' :
        target.available === true ? 'reuse' : 'unavailable';
      if (state === 'human') humanPrompts.push({ outcomeId: id, kind, prompt: rationale });
      return { ...check, state, affected: target?.affected === true,
        fingerprint: identity(taskId, [scope, check]) };
    });
    return { id, key, expected, forbidden, manual, features, rules, contributors, requirementRevision, checks,
      draft: !checks.some(c => c.required) || checks.some(c => c.state === 'draft') ? { expected, forbidden } : null };
  });
  const snapshot = { version: 1 as const, taskId, projectId, commit, contributions, outcomes, humanPrompts };
  return { ...snapshot, revision: identity(taskId, snapshot) };
}

export type VerificationPlan = ReturnType<typeof buildVerificationPlan>;

// Persist plain Classic QA with the opt-in plan so an older reader needs no new fields.
export function classicInstructions(original: string | null, plan: VerificationPlan) {
  if (original || !plan.outcomes.length) return original;
  const plain = (value: string) => value.replace(/\s+/g, ' ').replace(/[<>\[\]\\`*#_|]/g, '').trim();
  return ['## O que verificar', ...plan.outcomes.map(({ manual, expected, forbidden }) =>
    `- Verifique: ${plain(manual)}. Resultado esperado: ${plain(expected)}. Não deve ocorrer: ${plain(forbidden)}.`)].join('\n');
}

export function verificationCoverage(plan: VerificationPlan, visits: VerificationVisit[]) {
  const { revision, ...snapshot } = plan;
  if (plan.version !== 1 || identity(plan.taskId, snapshot) !== revision)
    throw new BadRequestException('Verification plan snapshot changed');
  const gaps: { outcomeId: string | null; fingerprint?: string; reason: string }[] = [];
  if (!plan.outcomes.length) gaps.push({ outcomeId: null, reason: 'missing-outcomes' });
  for (const { id: outcomeId, checks } of plan.outcomes) {
    if (!checks.some(c => c.required)) gaps.push({ outcomeId, reason: 'missing-check' });
    for (const check of checks) {
      if (check.state === 'inapplicable') continue;
      const { fingerprint } = check;
      if (check.state !== 'reuse') {
        gaps.push({ outcomeId, fingerprint, reason: check.state });
        continue;
      }
      const matches = visits.filter(v => v.projectId === plan.projectId && v.taskId === plan.taskId &&
        v.fingerprint === fingerprint && v.revisionId === check.revisionId && v.stepId === check.stepId &&
        v.branchId === check.branchId && v.persona === check.persona && v.environment === check.environment &&
        v.scenario === check.scenario && v.profile === check.profile);
      const visit = matches[0];
      const reason = matches.length !== 1 ? 'missing-or-ambiguous' :
        visit.buildRef !== check.build || (visit.currentBuild && visit.currentBuild !== check.build) ? 'changed' :
        visit.status !== 'passed' || !['passed', 'equivalent'].includes(visit.outcome) ? 'not-passed' :
        !isUUID(visit.runId) || !check.evidence?.every(e => visit[e]?.trim()) ? 'missing-evidence' :
        visit.errors?.length ? 'errors' :
        coverage(visit, check.build);
      if (reason !== 'fresh') gaps.push({ outcomeId, fingerprint, reason });
    }
  }
  return { version: 1, revision: plan.revision, gaps, complete: gaps.length === 0 };
}

export type PlanRequest = { verificationPlanVersion?: number; verificationOutcomes?: AcceptanceOutcome[] };

export function requestedPlan(input: PlanRequest) {
  if (input.verificationPlanVersion === undefined && input.verificationOutcomes === undefined) return false;
  if (!verificationEnabled) throw new BadRequestException();
  if (input.verificationPlanVersion !== 1) throw new BadRequestException('Expected verification plan version 1');
  if (input.verificationOutcomes !== undefined) acceptance(input.verificationOutcomes);
  return true;
}

// Called inside the task transaction. No scheduling, checklist edits or decision authority.
export async function taskVerification(tx: EntityManager, inventory: VerificationInventory | undefined,
  projectId: string, actorId: string, taskId: string, write?: PlanRequest) {
  if (!inventory) throw new ForbiddenException('Verification inventory unavailable');
  const [project] = await tx.query(
    'SELECT acronym, verification_policy AS policy FROM projects WHERE id=$1 FOR SHARE', [projectId]);
  if (!project || project.acronym.trim().toLowerCase() === 'arj' ||
      !['assisted', 'automated'].includes(project.policy?.mode) || project.policy.stopped !== false)
    throw new ForbiddenException('Verification unavailable');
  const facts = await inventory.read(tx, projectId, actorId, taskId);
  if (!facts || facts.snapshot.project.id !== projectId || !facts.version?.trim() ||
      !evaluateEligibility(facts.snapshot).eligibleIds.includes(taskId))
    throw new ForbiddenException('Task is not eligible');
  const family: (Contribution & {
    parent: string | null; status: string; is_bug: boolean; archived_in_cycle_id: string | null; review: string | null;
  })[] = await tx.query(`SELECT id, parent_task_id AS parent, plan_code_description AS implementation,
      status, is_bug, archived_in_cycle_id, metadata->>'reviewOnly' AS review
    FROM tasks WHERE project_id=$1 AND (id=$2 OR parent_task_id=$2) ORDER BY id FOR SHARE`, [projectId, taskId]);
  const members = facts.snapshot.tasks.filter(t => t.id === taskId || t.parentTaskId === taskId);
  if (family.length !== members.length || members.some(m => !family.some(row =>
    row.id === m.id && row.parent === m.parentTaskId && row.status === m.status &&
    !row.is_bug && !row.archived_in_cycle_id && row.review !== 'true'))) throw new ForbiddenException();
  const contributions = family.filter(m => m.id !== taskId)
    .map(({ id, implementation }) => ({ id, implementation }));
  const [prior] = await tx.query(`SELECT revision, authored FROM verification_plans
    WHERE task_id=$1 AND project_id=$2 ORDER BY seq DESC LIMIT 1`, [taskId, projectId]);
  const authored = write?.verificationOutcomes ?? prior?.authored ?? [];
  const impact = facts.planning ?? { commit: '', outcomes: [], candidates: [] };
  const verificationPlan = buildVerificationPlan({ id: taskId, projectId, contributions }, impact, authored);
  const { revision } = verificationPlan;
  if (write && (prior?.revision !== revision || identity(taskId, prior.authored) !== identity(taskId, authored)))
    await tx.query(`INSERT INTO verification_plans(project_id,task_id,revision,actor_id,authored,snapshot)
      VALUES ($1,$2,$3,$4,$5,$6)`, [projectId, taskId, revision, actorId, JSON.stringify(authored), verificationPlan]);
  const result = verificationCoverage(verificationPlan, impact.visits ?? []);
  const saved = !!write || prior?.revision === revision;
  if (!saved) result.gaps.push({ outcomeId: null, reason: 'refresh-required' });
  return { verificationPlan, verificationCoverage: { ...result, saved, complete: saved && result.complete } };
}
