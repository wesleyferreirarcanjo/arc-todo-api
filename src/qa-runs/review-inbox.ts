import { BadRequestException, ConflictException, ForbiddenException, Injectable, Optional } from '@nestjs/common';
import { isUUID } from 'class-validator';
import { createHash, randomUUID } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { taskVerification } from '../tasks/verification-plan';
import { decideTransition } from '../tasks/verification-transition';
import { VerificationInventory } from './verification-policy';

export type InboxChange = {
  projectId: string; taskId: string; revision: string; expectedVersion: string;
  action: 'pin' | 'unpin' | 'skip' | 'defer' | 'resume' | 'reorder'; position?: number;
};

@Injectable()
export class ReviewInbox {
  constructor(private db: DataSource, @Optional() private inventory?: VerificationInventory) {}

  list(userId: string, offset = 0, limit = 20) {
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100)
      throw new BadRequestException();
    return this.db.transaction(tx => this.page(tx, userId, offset, limit));
  }

  change(userId: string, input: InboxChange) {
    if (!input || ![input.projectId, input.taskId, input.revision].every(id => isUUID(id)) ||
        typeof input.expectedVersion !== 'string' ||
        !['pin', 'unpin', 'skip', 'defer', 'resume', 'reorder'].includes(input.action))
      throw new BadRequestException();
    return this.db.transaction(tx => this.page(tx, userId, 0, 20, input));
  }

  private async candidate(tx: EntityManager, userId: string, projectId: string, taskId: string) {
    const [member] = await tx.query(`SELECT 1 FROM project_members
      WHERE project_id=$1 AND user_id=$2 FOR SHARE`, [projectId, userId]);
    if (!member) return;
    const facts = await this.inventory!.read(tx, projectId, userId, taskId);
    if (!facts?.completion || !facts.transition || !facts.planning || facts.granted !== true ||
        facts.guidedReview !== true || !isUUID(facts.completion.runId) ||
        (facts.progress && (facts.progress.state !== 'human-review' ||
          facts.progress.planRevision !== facts.completion.planRevision ||
          (facts.progress.runId && facts.progress.runId !== facts.completion.runId)))) return;
    const { verificationPlan: plan, verificationCoverage } = await taskVerification(tx,
      { read: async () => facts }, projectId, userId, taskId, undefined, true);
    if (!verificationCoverage.saved || plan.review?.status !== 'ready') return;
    const [task] = await tx.query(`SELECT t.title, t.task_number, p.acronym, p.verification_policy AS policy,
        q.position, q.state, q.token
      FROM tasks t JOIN projects p ON p.id=t.project_id
      LEFT JOIN review_priorities q ON q.project_id=p.id AND q.task_id=t.id AND q.user_id=$3 AND q.revision=$4
      WHERE p.id=$1 AND t.id=$2 AND t.status IN ('dev_test','qa_test')`,
      [projectId, taskId, userId, plan.revision]);
    if (!task) return;
    const result = await decideTransition(tx, plan, facts.planning.visits ?? [], facts.transition,
      facts.completion, task.policy.epoch, facts.version);
    if (result.action !== 'review') return;
    const assigned = result.pending.filter(d => d.reviewerId === userId);
    if (!assigned.length) return;
    // Existing guided answers may be newer than the inventory projection.
    const resolved: { id: string }[] = await tx.query(`SELECT h->>'exceptionId' AS id FROM qa_runs r,
      jsonb_array_elements(r.state->'branches') b, jsonb_array_elements(b->'human') h
      WHERE r.project_id=$1 AND r.user_id=$2 AND r.state->'verification'->>'taskId'=$3
        AND h->>'exceptionId'=ANY($4::text[]) AND h->>'result' IS NOT NULL`,
      [projectId, userId, taskId, assigned.map(d => d.exceptionId)]);
    const decisions = plan.review.decisions.flatMap(({ decisionId, fingerprint, label, mode, checkpoint }) => {
      const match = assigned.find(d => d.fingerprint === fingerprint);
      if (!match || resolved.some(r => r.id === match.exceptionId)) return [];
      const branch = createHash('sha256').update(JSON.stringify([checkpoint.workflowId,
        checkpoint.revisionId, checkpoint.branchId, checkpoint.persona])).digest('hex');
      return [{ decisionId, fingerprint, exceptionId: match.exceptionId, label, mode, branch }];
    });
    if (!decisions.length) return;
    return { projectId, taskId, revision: plan.revision, title: task.title as string,
      displayId: '#' + task.acronym + '-' + task.task_number,
      readiness: 'ready' as const, decisions, decisionCount: decisions.length,
      verifiedMachine: facts.transition.results.length,
      position: task.position as number | null, token: task.token as string | null,
      state: (task.state ?? 'ready') as 'ready' | 'skipped' | 'deferred' };
  }

  private async page(tx: EntityManager, userId: string, offset: number, limit: number, input?: InboxChange) {
    if (!this.inventory?.reviewScope) throw new ForbiddenException();
    // Serialize devices including the first pin, when there is no priority row to lock.
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 1275))', [userId]);
    const scope = await this.inventory.reviewScope(tx, userId);
    const seen = new Set<string>();
    type Row = NonNullable<Awaited<ReturnType<ReviewInbox['candidate']>>>;
    const rows: Row[] = [];
    // ponytail: evaluate the small disposable scope before paging for exact totals.
    // A wider rollout needs an indexed projection of current verified candidates.
    for (const { projectId, taskId } of scope) {
      if (!isUUID(projectId) || !isUUID(taskId) || seen.has(taskId)) continue;
      try {
        const row = await this.candidate(tx, userId, projectId, taskId);
        if (row) {
          seen.add(taskId);
          rows.push(row);
        }
      } catch (error) {
        if (!(error instanceof ForbiddenException)) throw error;
      }
    }
    const rank = (row: Row) => row.state === 'deferred' ? 3 :
      row.state === 'skipped' ? 2 : row.position === null ? 1 : 0;
    const order = () => rows.sort((a, b) => rank(a) - rank(b) || (a.position ?? 0) - (b.position ?? 0) ||
      a.displayId.localeCompare(b.displayId, 'en', { numeric: true }) || a.taskId.localeCompare(b.taskId));
    const version = () => createHash('sha256').update(JSON.stringify(order())).digest('hex');
    if (input) {
      const target = rows.find(r => r.taskId === input.taskId && r.projectId === input.projectId &&
        r.revision === input.revision);
      if (!target || input.expectedVersion !== version()) throw new ConflictException('Refresh review inbox');
      const old = rows.map(r => ({ position: r.position, state: r.state }));
      const pins = rows.filter(r => r.position !== null && r !== target);
      const { action, position } = input;
      if (action === 'reorder') {
        if (target.position === null || position === undefined || !Number.isSafeInteger(position) ||
            position < 0 || position > pins.length) throw new BadRequestException();
        pins.splice(position, 0, target);
      } else if (action === 'pin') {
        if (target.position === null) pins.unshift(target);
        else pins.splice(rows.indexOf(target), 0, target);
      } else target.position = null;
      target.state = action === 'defer' ? 'deferred' : action === 'skip' ? 'skipped' : 'ready';
      pins.forEach((r, index) => { r.position = index; });
      for (const [index, row] of rows.entries()) {
        if (row.position === old[index].position && row.state === old[index].state) continue;
        row.token = randomUUID();
        await tx.query(`INSERT INTO review_priorities(user_id,project_id,task_id,revision,token,position,state)
          VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (user_id,project_id,task_id,revision)
          DO UPDATE SET token=EXCLUDED.token,position=EXCLUDED.position,state=EXCLUDED.state`,
          [userId, row.projectId, row.taskId, row.revision, row.token, row.position, row.state]);
      }
    }
    return { version: version(), taskCount: rows.length, decisionCount: rows.reduce((n, r) => n + r.decisionCount, 0),
      nextOffset: offset + limit < rows.length ? offset + limit : null,
      items: rows.slice(offset, offset + limit).map(({ state, position, token, ...item }) => ({
        ...item, pinned: position !== null, skipped: state === 'skipped', deferred: state === 'deferred',
      })) };
  }
}
