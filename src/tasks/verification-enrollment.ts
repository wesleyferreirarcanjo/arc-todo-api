import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { isUUID } from 'class-validator';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { EntityManager } from 'typeorm';
import { inspectSelection, UpgradeScope } from './verification-preview';

export type EnrollmentRequest = { previewId: string; expectedEpoch: number; confirm?: true; undo?: string };
export type Rehearsal = {
  projectId: string; isolated: boolean; previousStable: boolean; classicVerified: boolean;
  recoveryReceipt: string; rollbackVerified: boolean; unresolved: number; errorLimit: number;
  pins: { extension: string; skill: string; mcp: string }; pilot: unknown;
};
type Selection = Awaited<ReturnType<typeof inspectSelection>>['snapshots'];
type Entry = { id: string; enrollmentId: string; seq: string; removed: boolean };

// The pinned 7.1 report has zero observed errors but a capacity HOLD.
// Only the disposable fixture injects this grant. Never accept it in a request.
function checkRehearsal(grant: Rehearsal, undo: boolean) {
  if (grant.isolated !== true || !isUUID(grant.recoveryReceipt)) throw new ForbiddenException();
  if (undo) return;
  if (grant.previousStable !== true || grant.classicVerified !== true || grant.rollbackVerified !== true ||
      grant.unresolved !== 0 || grant.errorLimit !== 0 ||
      grant.pins?.skill !== 'ff0850561ca9fd852e5160a7751cc8af40f89722' ||
      grant.pins.mcp !== '679306aec8651d79c00fa8d662ca3ccdd814c0e0' ||
      grant.pins.extension !== '8409d8921c25ee0a5fb5769dc7009512a2b80787' ||
      !grant.pilot || createHash('sha256').update(JSON.stringify(grant.pilot)).digest('hex') !==
        '4acdc89f5d53ca8e13dfafef131443a43307b967fdf95047e143afffc17eb1ee')
    throw new ConflictException('Rehearsal evidence changed');
}

// Caller holds the project lock in a serializable transaction. The review contains
// the immutable before-image. Store only its reference and the exact inserted sequence.
export async function applySelection(tx: EntityManager, projectId: string, actorId: string,
  grant: Rehearsal, input: EnrollmentRequest, readScope: () => Promise<UpgradeScope | null>) {
  const { previewId, expectedEpoch, confirm, undo } = input;
  if (!isUUID(previewId) || !Number.isSafeInteger(expectedEpoch) ||
      (confirm !== undefined && confirm !== true) || (undo !== undefined && (!isUUID(undo) || !confirm)) ||
      Object.keys(input).some(k => !['previewId','expectedEpoch','confirm','undo'].includes(k)))
    throw new BadRequestException();
  checkRehearsal(grant, !!undo);
  const [review]: { revision: string; selection: Selection }[] = await tx.query(
    'SELECT revision, selection FROM verification_reviews WHERE project_id=$1 AND actor_id=$2 AND id=$3 FOR UPDATE',
    [projectId, actorId, previewId]);
  if (!review?.selection.length) throw new ForbiddenException();
  const scope = await readScope();
  if (!scope || scope.snapshot.project.id !== projectId || scope.snapshot.project.ownerId !== actorId)
    throw new ForbiddenException();
  const current = await inspectSelection(scope, projectId, actorId, expectedEpoch);
  const entries: Entry[] = await tx.query(`SELECT e.task_id AS id, e.decision_id AS "enrollmentId",
    e.summary->>'seq' AS seq, d.decision_id IS NOT NULL AS removed FROM verification_journal e
    LEFT JOIN verification_journal d ON d.project_id=e.project_id AND d.decision_id=e.decision_id AND d.action='detach'
    WHERE e.project_id=$1 AND e.actor_id=$2 AND e.action='enroll' AND e.summary->>'previewId'=$3`,
    [projectId, actorId, previewId]);
  const target = entries.find(e => e.enrollmentId === undo);
  if (undo && !target) throw new ForbiddenException();
  const conflicts: string[] = [];
  const cards = review.selection.map(({ id, plan }) => {
    const entry = entries.find(e => e.id === id);
    return { id, revision: plan.revision, enrollmentId: entry?.enrollmentId,
      state: entry?.removed ? 'removed' : entry ? 'attached' : 'preview' };
  });
  const result = { cards, excluded: current.excluded, conflicts };
  if (entries.length && entries.length !== cards.length) throw new ConflictException('Reconcile journal');
  if (target?.removed || (!target && entries.length)) return result;
  for (const saved of review.selection) {
    const { id, plan } = saved;
    if (target && id !== target.id) continue;
    const fresh = current.snapshots.find(item => item.id === id);
    if (!fresh || !isDeepStrictEqual(saved, JSON.parse(JSON.stringify(fresh))) ||
        !plan.outcomes.length || (!target && review.revision !== current.revision)) {
      conflicts.push(id);
      continue;
    }
    const existing = await tx.query(`SELECT seq, revision, snapshot FROM verification_plans
      WHERE project_id=$1 AND task_id=$2 FOR UPDATE`, [projectId, id]);
    if (target ? existing.length !== 1 || existing[0].seq !== target.seq ||
        existing[0].revision !== plan.revision || !isDeepStrictEqual(existing[0].snapshot, plan) : existing.length)
      conflicts.push(id);
  }
  if (conflicts.length || !confirm) return result;
  for (const card of cards) {
    if (target && card.id !== target.id) continue;
    const { plan } = review.selection.find(item => item.id === card.id)!;
    let seq = target?.seq;
    if (target) {
      await tx.query('DELETE FROM verification_plans WHERE project_id=$1 AND task_id=$2 AND seq=$3',
        [projectId, card.id, seq]);
      card.state = 'removed';
    } else {
      const [row] = await tx.query(`INSERT INTO verification_plans(project_id,task_id,revision,actor_id,authored,snapshot)
        VALUES ($1,$2,$3,$4,'[]',$5) RETURNING seq`, [projectId, card.id, card.revision, actorId, plan]);
      seq = row.seq;
      card.enrollmentId = randomUUID();
      card.state = 'attached';
    }
    await tx.query(`INSERT INTO verification_journal(project_id,decision_id,actor_id,task_id,action,summary)
      VALUES ($1,$2,$3,$4,$5,$6)`, [projectId, card.enrollmentId, actorId, card.id, target ? 'detach' : 'enroll',
      { previewId, seq, revision: card.revision, expectedEpoch, recoveryReceipt: grant.recoveryReceipt }]);
  }
  return result;
}
