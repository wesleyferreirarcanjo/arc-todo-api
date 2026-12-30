import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { isUUID } from 'class-validator';
import { createHash, randomUUID } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import { parseQaChecklistItems } from './task-qa-checklist.util';
import { evaluateEligibility, EligibilitySnapshot } from './verification-eligibility';
import { buildVerificationPlan, PlanImpact } from './verification-plan';

// Identity-only inventory first. Family reads must lock/recheck current versions in
// this transaction. Include ordered queue slots and references, never media bytes.
export type UpgradeScope = {
  snapshot: EligibilitySnapshot;
  family(id: string): Promise<{
    familyVersion: string; queueVersion: string;
    before: {
      id: string; title: string; testDescription: string | null;
      qaChecklistState: Record<string, unknown>; evidenceIds: string[]; historyIds: string[];
      queue: { position: number; id: string }[];
    };
    contributions: { id: string; implementation: string | null }[];
    planning: PlanImpact;
    // Reviewed positional item -> outcome keys. Never guess links from similar text.
    links: Record<string, string[]>;
  } | null>;
};
export type UpgradeSelection = { revision?: string; selected?: string[] };

export async function previewUpgrade(tx: EntityManager, scope: UpgradeScope | null,
  projectId: string, actorId: string, epoch: number, input: UpgradeSelection) {
  if (!scope || scope.snapshot.project.id !== projectId || scope.snapshot.project.ownerId !== actorId)
    throw new ForbiddenException();
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(key => !['revision', 'selected'].includes(key))) throw new BadRequestException();
  const { selected } = input;
  if ((selected !== undefined || input.revision !== undefined) &&
      (!Array.isArray(selected) || !selected.length || !selected.every(id => isUUID(id)) ||
       new Set(selected).size !== selected.length || typeof input.revision !== 'string'))
    throw new BadRequestException();
  const { revision, eligible, excluded, snapshots } = await inspectSelection(scope, projectId, actorId, epoch);
  if (!selected) return { revision, eligible, excluded };
  const chosen = snapshots.filter(s => selected.includes(s.id));
  if (input.revision !== revision || chosen.length !== selected.length)
    throw new ConflictException('Refresh the upgrade preview');
  const reviewId = randomUUID();
  await tx.query(`INSERT INTO verification_reviews(id, project_id, actor_id, revision, selection)
    VALUES ($1,$2,$3,$4,$5::jsonb)`, [reviewId, projectId, actorId, revision, JSON.stringify(chosen)]);
  return { reviewId, revision, count: chosen.length };
}

export async function inspectSelection(scope: UpgradeScope, projectId: string, actorId: string, epoch: number) {
  const { eligibleIds, exclusions: excluded, version } = evaluateEligibility(scope.snapshot);
  const eligible = [];
  const snapshots = [];
  for (const id of eligibleIds) {
    const detail = await scope.family(id);
    if (!detail || detail.before.id !== id || !detail.familyVersion?.trim() || !detail.queueVersion?.trim()) {
      excluded.push({ id, reason: 'incomplete-family' });
      continue;
    }
    const { before, contributions, planning, links, familyVersion, queueVersion } = detail;
    const plan = buildVerificationPlan({ projectId, id, contributions, testDescription: before.testDescription }, planning);
    const cases = parseQaChecklistItems(before.testDescription?.replace(/\r\n/g, '\n')).map(item => {
      const keys = links[item.id] ?? [];
      const outcome = keys.length === 1 ? plan.outcomes.find(o => o.key === keys[0]) : undefined;
      const checks = outcome?.checks.filter(c => c.required) ?? [];
      const kind = !outcome || checks.some(c => c.state === 'invalid') ? 'ambiguous' :
        !checks.length || checks.some(c => c.state === 'draft') ? 'missing' :
        checks.some(c => c.state === 'unavailable') ? 'resource' :
        checks.some(c => c.state === 'human') ? 'human' : 'existing';
      return { ...item, kind, outcomeId: outcome?.id, expected: outcome?.expected,
        reasons: checks.map(c => c.rationale) };
    });
    if (!cases.length) {
      excluded.push({ id, reason: 'no-checklist' });
      continue;
    }
    eligible.push({ id, title: before.title, cases, planRevision: plan.revision });
    const members = scope.snapshot.tasks.filter(t => t.id === id || t.parentTaskId === id)
      .map(({ id, parentTaskId, originProjectId, ownerId, status }) =>
        ({ id, parentTaskId, originProjectId, ownerId, status })).sort((a, b) => a.id.localeCompare(b.id));
    snapshots.push({ id, before, familyVersion, queueVersion, plan, links, cases, members });
  }
  const revision = createHash('sha256').update(JSON.stringify(
    [projectId, actorId, epoch, version, excluded, snapshots])).digest('hex');
  return { revision, eligible, excluded, snapshots };
}
