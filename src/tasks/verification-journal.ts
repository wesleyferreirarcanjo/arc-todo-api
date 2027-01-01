import { ConflictException, ForbiddenException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { isUUID } from 'class-validator';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { EntityManager } from 'typeorm';
import { Project } from '../projects/project.entity';
import type { VerificationInventory } from '../qa-runs/verification-policy';
import { retentionDays } from './retention-days';
import { stageAfterStatus } from '../goals/goal-stage.util';
import { waitsForDecision } from '../goals/waits-for-decision';
import { Task } from './task.entity';
import { buildVerificationPlan } from './verification-plan';
import { decideTransition } from './verification-transition';
import { TaskStatus } from './task.enums';
import { evaluateEligibility } from './verification-eligibility';

export type Completion = {
  build: string; planRevision: string; runId: string; recoverUntil: string;
  evidenceIds: string[]; logIds: string[];
};
export type DecisionChange = Completion & {
  decisionId: string; projectId: string; actorId: string; taskId: string; epoch: number; version: string;
};
type Member = { id: string; version: string; status: TaskStatus; archived: boolean };
type Slot = { id: string; userId: string; position: number };
type Summary = {
  request: string; proof: Completion; epoch: number; before: Member; after: Member[];
  slots: Slot[]; queueVersion: string; reason: 'verified';
};
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

// One project lock serializes policy changes, retries and competing compensations.
// The caller owns the transaction. Never invoke the normal notification/agent hooks here.
export class VerificationJournal {
  constructor(
    private tx: EntityManager, private projectId: string, private actorId: string,
    private config: ConfigService, private inventory?: VerificationInventory,
  ) {}

  private async open(decisionId: string) {
    if (!this.inventory || !isUUID(decisionId)) throw new ForbiddenException();
    const project = await this.tx.findOne(Project, {
      where: { id: this.projectId }, select: ['id', 'organizationId', 'acronym', 'verificationPolicy', 'nextTaskNumber'],
      lock: { mode: 'pessimistic_write' },
    });
    if (!project || project.acronym.trim().toLowerCase() === 'arj') throw new ForbiddenException();
    const entries: { action: string; task_id: string; summary: Summary }[] = await this.tx.query(
      'SELECT action, task_id, summary FROM verification_journal WHERE project_id=$1 AND decision_id=$2',
      [this.projectId, decisionId]);
    return { project, routed: entries.find(e => e.action === 'review' || e.action === 'finding'), prior: entries.find(e => e.action === 'complete'), reversed: entries.some(e => e.action === 'reverse') };
  }

  private async facts(taskId: string) {
    const facts = await this.inventory?.read(this.tx, this.projectId, this.actorId, taskId);
    if (!facts || facts.granted !== true || facts.snapshot.project.id !== this.projectId ||
        facts.snapshot.project.ownerId !== this.actorId) throw new ForbiddenException();
    return facts;
  }

  private async family(taskId: string): Promise<Member[]> {
    return this.tx.query(`SELECT id, xmin::text AS version, status, archived_in_cycle_id IS NOT NULL AS archived
      FROM tasks WHERE project_id=$1 AND (id=$2 OR parent_task_id=$2) ORDER BY id FOR UPDATE`,
      [this.projectId, taskId]);
  }

  private async evidence(ids: string[], proof: Completion, until: number) {
    const cutoff = new Date(until - retentionDays(this.config) * 86400000);
    for (const [table, required] of [['task_evidence', proof.evidenceIds], ['task_logs', proof.logIds]] as const) {
      const rows = await this.tx.query(`SELECT id FROM ${table} WHERE task_id=ANY($1::uuid[])
        AND id=ANY($2::uuid[]) AND created_at > $3 FOR SHARE`, [ids, required, cutoff]);
      if (rows.length !== required.length) return false;
    }
    return true;
  }

  private async slots(taskId: string): Promise<Slot[]> {
    return this.tx.query(`SELECT id, user_id AS "userId", position FROM qa_queue_items
      WHERE project_id=$1 AND task_id=$2 ORDER BY user_id FOR UPDATE`, [this.projectId, taskId]);
  }

  private async queues(slots: Slot[]) {
    const users = slots.map(s => s.userId);
    if (!users.length) return digest([]);
    const members = await this.tx.query(`SELECT user_id FROM project_members
      WHERE project_id=$1 AND user_id=ANY($2::uuid[]) ORDER BY user_id FOR SHARE`, [this.projectId, users]);
    if (members.length !== users.length) return null;
    // Lock the FK parents even if a removed item was the last one in a queue.
    await this.tx.query('SELECT id FROM users WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE', [users]);
    const [foreign] = await this.tx.query(`SELECT 1 FROM qa_queue_items
      WHERE user_id=ANY($1::uuid[]) AND project_id<>$2 LIMIT 1`, [users, this.projectId]);
    if (foreign) return null;
    const rows = await this.tx.query(`SELECT id, user_id, position, xmin::text FROM qa_queue_items
      WHERE project_id=$1 AND user_id=ANY($2::uuid[]) ORDER BY user_id, position FOR UPDATE`, [this.projectId, users]);
    return digest(rows);
  }

  private async shift(slot: Slot, restore: boolean) {
    const args = [this.projectId, slot.userId, slot.position];
    // Temporary negative positions preserve the immediate unique constraint.
    await this.tx.query(`UPDATE qa_queue_items SET position=-position-1
      WHERE project_id=$1 AND user_id=$2 AND position >= $3`, args);
    await this.tx.query(`UPDATE qa_queue_items SET position=-position-1+$3
      WHERE project_id=$1 AND user_id=$2 AND position<0`, [this.projectId, slot.userId, restore ? 1 : -1]);
  }

  async recordDecision(change: DecisionChange) {
    const result = await this.decideTransition(change);
    if (result.action !== 'complete') throw new ConflictException('Verification did not pass');
    return change.decisionId;
  }

  async decideTransition(change: DecisionChange) {
    const { decisionId, taskId, epoch, version, build, planRevision, runId, evidenceIds, logIds, recoverUntil } = change;
    const proof = { build, planRevision, runId, evidenceIds, logIds, recoverUntil };
    const until = Date.parse(recoverUntil);
    if (![taskId, runId, planRevision].every(id => isUUID(id)) || !Number.isSafeInteger(epoch) ||
        typeof version !== 'string' || !version.trim() || typeof build !== 'string' || !/^[a-f0-9]{7,64}$/i.test(build) ||
        !Number.isFinite(until) || new Date(until).toISOString() !== recoverUntil ||
        ![evidenceIds, logIds].every(ids => Array.isArray(ids) && ids.every(id => isUUID(id))))
      throw new ConflictException('Invalid verification references');
    const { project, prior, routed } = await this.open(decisionId);
    const request = digest([taskId, this.actorId, epoch, version, proof]);
    if (prior || routed) {
      await this.facts(taskId);
      if ((prior ?? routed)!.summary.request !== request) throw new ConflictException('Decision ID already used');
      return { action: prior ? 'complete' : routed!.action, decisionId, duplicate: true };
    }
    const policy = project.verificationPolicy;
    if (!policy || !['assisted', 'automated'].includes(policy.mode) || policy.stopped !== false || policy.epoch !== epoch)
      throw new ConflictException('Stale or unauthorized decision');
    const authorize = async () => {
      const facts = await this.facts(taskId);
      if (facts.version !== version || !isDeepStrictEqual(facts.completion, proof) ||
          !evaluateEligibility(facts.snapshot, true).eligibleIds.includes(taskId))
        throw new ConflictException('Stale or unauthorized decision');
      return facts;
    };
    await authorize();

    const [cycle] = await this.tx.query(`SELECT end_date::text AS deadline FROM board_cycles
      WHERE project_id=$1 AND status='active' FOR UPDATE`, [this.projectId]);
    const members = await this.family(taskId);
    // A human edit may have committed while we waited for the cycle and task locks.
    const facts = await authorize();
    const before = members.find(m => m.id === taskId);
    const root = facts.snapshot.tasks.find(t => t.id === taskId)!;
    if (!before || ![TaskStatus.DEV_TEST, TaskStatus.QA_TEST].includes(before.status) || members.length !== root.childIds.length + 1 ||
        members.some(m => m.archived || !facts.snapshot.tasks.some(t => t.id === m.id &&
          t.status === m.status && (m.id === taskId || t.parentTaskId === taskId))))
      throw new ConflictException('Changed task family');
    if (!cycle || until <= Date.now() || !(until < Date.parse(cycle.deadline + 'T00:00:00Z') + 86400000) ||
        !await this.evidence(members.map(m => m.id), proof, until))
      throw new ConflictException('Recovery window unavailable');

    const family = await this.tx.find(Task, {
      where: [{ projectId: this.projectId, id: taskId }, { projectId: this.projectId, parentTaskId: taskId }],
      select: ['id', 'parentTaskId', 'isBug', 'bugReason', 'metadata', 'status', 'planCodeDescription', 'testDescription'],
      order: { id: 'ASC' },
    });
    const hold = (reason: string) => ({ action: 'hold' as const, reason });
    if (family.length !== members.length || family.some(t => t.isBug || t.bugReason || t.metadata?.reviewOnly ||
        (t.id === taskId ? t.parentTaskId !== null : t.status !== TaskStatus.DONE))) return hold('family');
    const [saved] = await this.tx.query(`SELECT revision, authored FROM verification_plans
      WHERE project_id=$1 AND task_id=$2 ORDER BY seq DESC LIMIT 1`, [this.projectId, taskId]);
    if (!facts.planning || saved?.revision !== planRevision) return hold('plan');
    const contributions = family.filter(t => t.id !== taskId)
      .map(t => ({ id: t.id, implementation: t.planCodeDescription }));
    const plan = buildVerificationPlan({ projectId: this.projectId, id: taskId, contributions,
      testDescription: family.find(t => t.id === taskId)?.testDescription }, facts.planning, saved.authored);
    const result = await decideTransition(this.tx, plan, facts.planning.visits ?? [], facts.transition,
      proof, epoch, version);
    if (result.action === 'hold') return result;
    if (policy.mode === 'assisted') return { action: 'hold', recommendation: result.action };

    if (result.action !== 'complete') {
      let reportId;
      if (result.action === 'review') {
        if (before.status === TaskStatus.QA_TEST) return hold('already-requested');
        await this.tx.update(Task, taskId, { status: TaskStatus.QA_TEST, goalStage: 'running' });
      } else {
        const { expected, observed, classification, fingerprint } = result.finding;
        const [existing] = await this.tx.query(`SELECT summary FROM verification_journal
          WHERE project_id=$1 AND task_id=$2 AND action='finding'
          AND summary->'finding'->>'fingerprint'=$3 AND summary->'proof'->>'build'=$4 LIMIT 1`,
          [this.projectId, taskId, fingerprint, build]);
        if (existing) return { action: 'finding', reportId: existing.summary.reportId, duplicate: true };
        const reason = [`Task ${taskId}, run ${runId}, build ${build}.`, `Expected: ${expected}`,
          `Observed: ${observed}`, `Evidence: ${evidenceIds.join(', ')}`].join('\n');
        const report = this.tx.create(Task, { projectId: this.projectId, createdById: this.actorId,
          taskNumber: project.nextTaskNumber, title: classification === 'product' ? 'Product defect' : 'Workflow correction',
          planCodeDescription: reason, isBug: classification === 'product',
          ...(classification === 'product' && { bugReason: reason, buggedById: this.actorId, buggedAt: new Date() }) });
        await this.tx.increment(Project, { id: this.projectId }, 'nextTaskNumber', 1);
        reportId = (await this.tx.save(report)).id;
      }
      await this.tx.query(`INSERT INTO verification_journal(project_id,decision_id,actor_id,task_id,action,summary)
        VALUES ($1,$2,$3,$4,$5,$6)`, [this.projectId, decisionId, this.actorId, taskId, result.action,
        { request, proof, epoch, before, reportId, ...result }]);
      return { ...result, decisionId, reportId };
    }
    const [review] = await this.tx.query(`SELECT summary FROM verification_journal
      WHERE project_id=$1 AND task_id=$2 AND action='review' AND summary->'proof'->>'runId'=$3
      ORDER BY recorded_at DESC LIMIT 1`, [this.projectId, taskId, runId]);
    if (review && review.summary.pending.some((pending: { reviewerId: string; exceptionId: string; fingerprint: string }) =>
        !facts.transition?.reviews.some(r => r.exceptionId === pending.exceptionId &&
          r.fingerprint === pending.fingerprint && r.reviewerId === pending.reviewerId))) return hold('reviewers');
    const findings = await this.tx.query(`SELECT summary FROM verification_journal j
      WHERE project_id=$1 AND task_id=$2 AND action='finding' AND NOT EXISTS (
        SELECT 1 FROM verification_journal c WHERE c.task_id=j.task_id AND c.project_id=j.project_id
          AND c.action='complete' AND c.recorded_at>j.recorded_at AND NOT EXISTS (
            SELECT 1 FROM verification_journal r WHERE r.project_id=c.project_id AND r.decision_id=c.decision_id
              AND r.action='reverse')) ORDER BY recorded_at DESC`, [this.projectId, taskId]);
    for (const last of findings) {
      const fix = facts.transition?.fix;
      const report = await this.tx.findOne(Task, { where: { id: last.summary.reportId, projectId: this.projectId },
        lock: { mode: 'pessimistic_read' } });
      const failed = last.summary.finding;
      if (!report || report.isBug || report.bugReason || report.status !== TaskStatus.DONE || !fix ||
          evidenceIds.some(id => last.summary.proof.evidenceIds.includes(id)) ||
          (last === findings[0] && (fix.previousRunId !== last.summary.proof.runId ||
            fix.previousBuild !== last.summary.proof.build)) ||
          !plan.outcomes.some(o => o.id === last.summary.finding.outcomeId &&
            o.checks.some(c => c.workflowId === failed.workflowId && c.persona === failed.persona &&
              c.stepId === failed.stepId && c.branchId === failed.branchId &&
              (last === findings[0] ? c.fingerprint === fix.failed : fix.impacted.includes(c.fingerprint)))))
        return hold('retest');
    }
    const [used] = await this.tx.query(`SELECT 1 FROM verification_journal WHERE project_id=$1 AND task_id=$2
      AND action='complete' AND summary->'proof'->>'runId'=$3`, [this.projectId, taskId, runId]);
    if (used) return hold('duplicate-run');
    const slots = await this.slots(taskId);
    if (!await this.queues(slots)) throw new ConflictException('Queue ownership changed');
    await this.tx.query('DELETE FROM qa_queue_items WHERE project_id=$1 AND task_id=$2', [this.projectId, taskId]);
    for (const slot of slots) await this.shift(slot, false);
    const queueVersion = await this.queues(slots);
    if (!queueVersion) throw new ConflictException('Queue ownership changed');
    if (until <= Date.now()) throw new ConflictException('Recovery window unavailable');
    await this.tx.query("UPDATE tasks SET status='done', goal_stage='done', updated_at=clock_timestamp() WHERE id=$1", [taskId]);
    const summary: Summary = { request, proof, epoch, before, after: await this.family(taskId),
      slots, queueVersion, reason: 'verified' };
    await this.tx.query(`INSERT INTO verification_journal(project_id,decision_id,actor_id,task_id,action,summary)
      VALUES ($1,$2,$3,$4,'complete',$5)`, [this.projectId, decisionId, this.actorId, taskId, summary]);
    return { action: 'complete' as const, decisionId };
  }

  async undo(decisionId: string, apply: boolean) {
    const { project, prior, reversed } = await this.open(decisionId);
    if (!prior) throw new ForbiddenException();
    const { task_id: taskId, summary } = prior;
    if (reversed) {
      await this.facts(taskId);
      return { outcome: 'already-reversed', taskId };
    }
    const { before, after, proof, slots, queueVersion } = summary;
    const actions = { taskId, restoreStatus: before.status, queues: slots.map(({ userId, position }) => ({ userId, position })) };
    const blocked = (outcome: 'conflict' | 'reconcile', reason: string) => ({ ...actions, outcome, reason });
    const scope = async () => {
      const { snapshot } = await this.facts(taskId);
      if (snapshot.tasks.some(t => after.some(m => m.id === t.id) && t.archivedInCycleId))
        return 'archived';
      // Recheck eligibility for the state being restored, retaining all current safety facts.
      const eligible = evaluateEligibility({ ...snapshot, tasks: snapshot.tasks.map(t =>
        t.id === taskId ? { ...t, status: before.status } : t) }, true);
      return eligible.eligibleIds.includes(taskId) ? null : 'scope';
    };
    const initial = await scope();
    if (initial) return blocked('reconcile', initial);
    const [pending] = await this.tx.query(`SELECT 1 FROM qa_runs
      WHERE project_id=$1 AND state->'verification'->>'taskId'=ANY($2::text[])
        AND (active OR state @> '{"branches":[{"status":"uncertain"}]}') LIMIT 1 FOR SHARE`,
      [this.projectId, after.map(m => m.id)]);
    if (pending) return blocked('reconcile', 'uncertain');
    await this.tx.query("SELECT id FROM board_cycles WHERE project_id=$1 AND status='active' FOR UPDATE", [this.projectId]);
    const current = await this.family(taskId);
    if (current.some(m => m.archived)) return blocked('reconcile', 'archived');
    if (current.length < after.length) return blocked('reconcile', 'missing-task');
    if (Date.now() >= Date.parse(proof.recoverUntil) ||
        !await this.evidence(after.map(m => m.id), proof, Date.now()))
      return blocked('reconcile', 'expired');
    if (!isDeepStrictEqual(current, after)) return blocked('conflict', 'task-version');
    const reason = await scope();
    if (reason) return blocked('reconcile', reason);
    if ((await this.slots(taskId)).length || await this.queues(slots) !== queueVersion)
      return blocked('conflict', 'queue-version');
    if (Date.now() >= Date.parse(proof.recoverUntil)) return blocked('reconcile', 'expired');
    if (!apply) return { ...actions, outcome: 'reversible' };

    const [{ goal_stage }] = await this.tx.query('SELECT goal_stage FROM tasks WHERE id=$1', [taskId]);
    const stage = stageAfterStatus(goal_stage, before.status as TaskStatus);
    await this.tx.query('UPDATE tasks SET status=$2, goal_stage=$3, updated_at=clock_timestamp() WHERE id=$1',
      [taskId, before.status, stage === 'ready' && await waitsForDecision(this.tx, taskId) ? 'discuss' : stage]);
    for (const slot of slots) {
      await this.shift(slot, true);
      await this.tx.query(`INSERT INTO qa_queue_items(id,user_id,task_id,project_id,organization_id,position)
        VALUES ($1,$2,$3,$4,$5,$6)`, [slot.id, slot.userId, taskId, this.projectId, project.organizationId, slot.position]);
    }
    await this.tx.query(`INSERT INTO verification_journal(project_id,decision_id,actor_id,task_id,action,summary)
      VALUES ($1,$2,$3,$4,'reverse',$5)`, [this.projectId, decisionId, this.actorId, taskId, actions]);
    return { ...actions, outcome: 'reversed' };
  }
}
