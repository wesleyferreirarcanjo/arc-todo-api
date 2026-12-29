import { resolveResources } from './sources';
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { isUUID } from 'class-validator';
import { randomUUID } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { ProjectAccessService } from '../projects/project-access.service';
import { GenerationJob, GenerationUnit } from './generation.entity';
import { buildPlan, digest, key, list, normalize, only, PlanInput, ref, requireInput } from './plan';

export interface GenerationInput extends PlanInput {
  jobId: string;
  planDigest: string;
  requestId: string;
  cursor?: string;
  fields?: string[];
  unitId: string;
  workerId: string;
  lease: string;
  expectedRevision: number;
  state: string;
  resultRefs: string[];
  usage?: Record<string, number>;
  decision?: string;
  reconciledKeys?: string[];
}

const graph = ['product', 'scope', 'sourceRefs', 'options'];
const write = ['jobId', 'requestId'];
const allowed = new Map([
  ['plan', [...graph, 'cursor']],
  ['start', [...graph, 'planDigest', 'requestId']],
  ['status', ['jobId', 'cursor', 'fields']],
  ['claim', [...write, 'unitId', 'workerId']],
  ['checkpoint', [...write, 'unitId', 'lease', 'expectedRevision', 'state', 'resultRefs', 'usage', 'decision']],
  ['cancel', write],
  ['resume', [...write, 'expectedRevision', 'reconciledKeys']],
]);
const metrics = ['estimatedTokens', 'reportedTokens', 'durationMs', 'cacheHits'];
function check(valid: unknown, message: string): asserts valid {
  if (!valid) throw new ConflictException(message);
}
function page<T>(all: T[], cursor = '0') {
  requireInput(typeof cursor === 'string' && /^\d{1,4}$/.test(cursor) && +cursor < all.length);
  let end = Math.min(+cursor + 10, all.length);
  while (end > +cursor + 1 && Buffer.byteLength(JSON.stringify(all.slice(+cursor, end))) > 3500) end--;
  return { units: all.slice(+cursor, end), next: end < all.length ? String(end) : null };
}
function counts(values: string[]) {
  const totals: Record<string, number> = {};
  for (const value of values) totals[value] = (totals[value] || 0) + 1;
  return totals;
}

@Injectable()
export class GenerationService {
  constructor(private readonly db: DataSource, private readonly access: ProjectAccessService) {}

  async mutate<T>(tx: EntityManager, ownerId: string, projectId: string, operation: string,
                  body: { requestId: string }, run: () => Promise<T>): Promise<T> {
    requireInput(key(body.requestId));
    const args = [ownerId, projectId, body.requestId];
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [args.join(':')]);
    const [old] = await tx.query(
      'SELECT * FROM generation_requests WHERE owner_id=$1 AND project_id=$2 AND request_id=$3', args);
    const hash = digest(body);
    if (old) {
      check(old.operation === operation && old.digest === hash, 'Request key already used.');
      return old.result;
    }
    const result = await run();
    await tx.query('INSERT INTO generation_requests VALUES ($1,$2,$3,$4,$5,$6)',
      [...args, operation, hash, JSON.stringify(result)]);
    return result;
  }

  async resolveRefs(tx: EntityManager, ownerId: string, projectId: string, product: string, refs: string[], depth = 0): Promise<Map<string, string>> {
    const hashes = new Map<string, string>();
    const ids = (prefix: string) => refs.filter(r => r.startsWith(prefix + ':')).map(r => r.split(':')[1]);
    const productIds = ids('product');
    if (productIds.length) {
      const rows = await tx.query(`SELECT id, hash FROM project_product_records
        WHERE project_id=$1 AND map_id=$2 AND id=ANY($3::text[]) FOR SHARE`, [projectId, product, productIds]);
      for (const row of rows) hashes.set('product:' + row.id, row.hash);
    }
    const tasks = ids('task').filter(id => isUUID(id));
    if (tasks.length) {
      const rows = await tx.query(`SELECT id, updated_at::text AS version FROM tasks
        WHERE project_id=$1 AND id=ANY($2::uuid[]) FOR SHARE`, [projectId, tasks]);
      for (const row of rows) hashes.set('task:' + row.id, digest(row.version));
    }
    const workflows = ids('workflow').filter(id => isUUID(id));
    if (workflows.length) {
      const rows = await tx.query(`SELECT w.id, r.id AS version FROM workflows w
        JOIN workflow_projects p ON p.workflow_id=w.id
        JOIN workflow_revisions r ON r.workflow_id=w.id AND r.revision=w.published_revision
        WHERE p.project_id=$1 AND w.id=ANY($2::uuid[]) FOR SHARE`, [projectId, workflows]);
      for (const row of rows) hashes.set('workflow:' + row.id, row.version);
    }
    await resolveResources(this, tx, ownerId, projectId, refs, hashes, depth);
    return hashes;
  }

  async assertJob(tx: EntityManager, ownerId: string, projectId: string, jobId: string) {
    requireInput(isUUID(jobId));
    const job = await tx.findOne(GenerationJob, { where: { id: jobId, ownerId, projectId },
      lock: { mode: 'pessimistic_write' } });
    if (!job) throw new NotFoundException('Generation job unavailable.');
    return job;
  }

  private async inspect(tx: EntityManager, job: GenerationJob) {
    const units = await tx.find(GenerationUnit, { where: { jobId: job.id }, order: { unitId: 'ASC' } });
    const refs = await this.resolveRefs(tx, job.ownerId, job.projectId, job.plan.product,
      [...job.plan.sourceRefs, ...units.flatMap(u => Object.keys(u.resultHashes))]);
    const planned = buildPlan(job.plan, refs, units);
    const byId = new Map(planned.map(u => [u.unitId, u]));
    const specs = new Map(job.plan.scope.units.map(u => [u.unitId, u]));
    const valid = new Set(planned.filter(p => p.reason === 'reusable').map(p => p.unitId));
    const [{ now }] = await tx.query('SELECT clock_timestamp() AS now');
    return units.map(unit => {
      const p = byId.get(unit.unitId)!;
      const spec = specs.get(unit.unitId)!;
      const fresh = p.reason !== 'blocked' && p.fingerprint === unit.fingerprint;
      const expired = unit.state === 'leased' && Number(unit.expiresAt) <= now;
      const uncertain = spec.effectKey && (expired || unit.state === 'uncertain');
      const ready = fresh && !uncertain && (unit.state === 'pending' || expired) &&
        unit.dependsOn.every(id => valid.has(id));
      const state = valid.has(unit.unitId) ? 'succeeded' : uncertain ? 'uncertain' :
        !fresh || unit.state === 'succeeded' ? 'stale' : ready ? 'ready' : expired ? 'pending' : unit.state;
      return { unit, p, spec, state, fresh, expired };
    });
  }

  async assertLease(tx: EntityManager, ownerId: string, projectId: string, jobId: string, unitId: string, lease: string) {
    const job = await this.assertJob(tx, ownerId, projectId, jobId);
    const rows = await this.inspect(tx, job);
    const row = rows.find(r => r.unit.unitId === unitId);
    check(job.state === 'active' && row?.state === 'leased' && row.unit.lease === lease &&
      row.unit.dependsOn.every(id => rows.some(r => r.unit.unitId === id && r.state === 'succeeded')),
      'Lease expired or inputs changed.');
    return this.lockUnit(tx, jobId, unitId);
  }

  private lockUnit(tx: EntityManager, jobId: string, unitId: string) {
    return tx.findOneOrFail(GenerationUnit, { where: { jobId, unitId }, lock: { mode: 'pessimistic_write' } });
  }

  private async preview(tx: EntityManager, ownerId: string, projectId: string, body: GenerationInput, start: boolean) {
    const plan = normalize(body);
    const prior = await tx.query(`SELECT DISTINCT ON (u.unit_id) u.unit_id AS "unitId", u.fingerprint,
      u.result_hashes AS "resultHashes", u.state FROM generation_units u
      JOIN generation_jobs j ON j.id=u.job_id
      WHERE j.owner_id=$1 AND j.project_id=$2 AND j.plan->>'product'=$3 AND u.unit_id=ANY($4::text[])
      ORDER BY u.unit_id, j.created_at DESC, j.id DESC`,
      [ownerId, projectId, plan.product, plan.scope.units.map(u => u.unitId)]);
    const refs = await this.resolveRefs(tx, ownerId, projectId, plan.product,
      [...plan.sourceRefs, ...prior.flatMap((u: GenerationUnit) => Object.keys(u.resultHashes))]);
    const planned = buildPlan(plan, refs, prior);
    const planDigest = digest({ plan, planned });
    const summary = planned.map((p, i) => ({
      unitId: p.unitId, reason: p.reason, detail: p.detail, fingerprint: p.fingerprint,
      estimatedTokens: p.reason === 'reusable' ? 0 : plan.scope.units[i].estimatedTokens ?? null,
    }));
    if (!start) return { planDigest, counts: counts(planned.map(p => p.reason)),
      estimatedWork: { units: summary.filter(u => u.reason !== 'reusable').length,
        estimatedTokens: summary.some(u => u.estimatedTokens === null) ? null :
          summary.reduce((n, u) => n + u.estimatedTokens!, 0) }, ...page(summary, body.cursor) };
    check(body.planDigest === planDigest, 'Preview changed. Plan again.');
    check(!planned.some(p => p.reason === 'blocked'), 'Resolve blocked units before starting.');
    const jobId = randomUUID();
    const state = planned.every(p => p.reason === 'reusable') ? 'completed' : 'active';
    await tx.insert(GenerationJob, { id: jobId, ownerId, projectId, plan, state, revision: 1 });
    await tx.insert(GenerationUnit, planned.map((p, i) => ({
      jobId, unitId: p.unitId, fingerprint: p.fingerprint, dependsOn: plan.scope.units[i].dependsOn,
      resultHashes: p.resultHashes, state: p.reason === 'reusable' ? 'succeeded' : 'pending',
      attempts: 0, revision: 1, decision: plan.scope.units[i].approval ? 'approved' : null,
    })));
    return { jobId, revision: 1 };
  }

  async execute(ownerId: string, projectId: string, operation: string, body: GenerationInput,
                internalTx?: EntityManager): Promise<unknown> {
    const fields = allowed.get(operation);
    requireInput(fields);
    only(body, fields);
    // Internal callers have already checked access before opening their transaction.
    if (!internalTx) await this.access.assertProjectAccess(ownerId, projectId);
    const run = async (tx: EntityManager) => {
      if (operation === 'plan') return this.preview(tx, ownerId, projectId, body, false);
      if (operation === 'start') return this.mutate(tx, ownerId, projectId, operation, body,
        () => this.preview(tx, ownerId, projectId, body, true));
      const job = await this.assertJob(tx, ownerId, projectId, body.jobId);
      if (!internalTx && (operation === 'claim' || operation === 'checkpoint')) {
        check(job.plan.options?.renderer !== 'tutorial-browser', 'Use the project browser renderer.');
      }
      const rows = await this.inspect(tx, job);
      const present = () => {
        const fields = body.fields ?? [];
        requireInput(list(fields, v => ['units', 'resultRefs', 'usage'].includes(String(v))));
        const offset = Number(body.cursor ?? '0');
        const { units: ids } = page(rows.map(r => r.unit.unitId), body.cursor);
        const slice = rows.slice(offset, offset + ids.length);
        const render = () => {
          const next = offset + slice.length < rows.length ? String(offset + slice.length) : null;
          const readyIds = job.state === 'active' ? slice.filter(r => r.state === 'ready').map(r => r.unit.unitId) : [];
          const decisions = slice.filter(r => r.unit.decision || r.state === 'uncertain' || r.state === 'blocked')
            .map(({ unit, state, spec }) => ({ unitId: unit.unitId, decision: unit.decision,
              effectKey: state === 'uncertain' ? spec.effectKey : undefined }));
          const used = rows.filter(r => r.unit.attempts > 0);
          const usage = Object.fromEntries(metrics.map(k => [k, !used.length || used.some(r => r.unit.usage?.[k] == null)
            ? null : used.reduce((sum, r) => sum + r.unit.usage![k], 0)]));
          const units = fields.length ? slice.map(({ unit, state, spec }) => ({
            outputContract: spec.outputContract, options: { ...job.plan.options, ...spec.options },
            modelPolicy: spec.options?.modelPolicy ?? job.plan.options?.modelPolicy ?? null,
            expiresAt: state === 'leased' ? unit.expiresAt : undefined,
            unitId: unit.unitId, state, unitRevision: unit.revision, attempts: unit.attempts,
            usage: fields.includes('usage') ? unit.usage : undefined,
            resultRefs: fields.includes('resultRefs') && state === 'succeeded' ? Object.keys(unit.resultHashes) : undefined,
          })) : undefined;
          const totals = counts(rows.map(r => r.state));
          return { jobId: job.id, state: job.state === 'completed' && totals.succeeded !== rows.length ? 'stale' : job.state,
            revision: job.revision, counts: totals, remaining: rows.length - (totals.succeeded ?? 0),
            readyIds, decisions, usage, units, next };
        };
        while (slice.length > 1 && Buffer.byteLength(JSON.stringify(render())) > 4096) slice.pop();
        return render();
      };
      if (operation === 'status') return present();
      return this.mutate(tx, ownerId, projectId, operation, body, async () => {
        job.revision++;
        const save = () => tx.update(GenerationJob, job.id, { state: job.state, revision: job.revision });
        if (operation === 'cancel') {
          job.state = 'canceled';
          await save();
          return { state: job.state, revision: job.revision };
        }
        if (operation === 'resume') {
          check(job.revision - 1 === body.expectedRevision, 'Refresh job revision.');
          const reconciled = body.reconciledKeys ?? [];
          requireInput(list(reconciled, key));
          const changed: GenerationUnit[] = [];
          for (const r of rows) {
            const { unit, spec, p } = r;
            if (r.state === 'succeeded' || (r.state === 'leased' && job.state === 'active' &&
                unit.dependsOn.every(id => rows.some(d => d.unit.unitId === id && d.state === 'succeeded')))) continue;
            const uncertain = spec.effectKey && unit.attempts && !reconciled.includes(spec.effectKey);
            const state = uncertain ? 'uncertain' : p.reason === 'blocked' || unit.decision === 'rejected' ||
              unit.decision === 'pending' ? 'blocked' : 'pending';
            Object.assign(unit, { state, fingerprint: p.fingerprint, lease: null, workerId: null, expiresAt: null,
              resultHashes: {}, revision: unit.revision + 1 });
            changed.push(unit);
            r.state = state === 'pending' && unit.dependsOn.every(id =>
              rows.some(d => d.unit.unitId === id && d.state === 'succeeded')) ? 'ready' : state;
          }
          if (changed.length) await tx.save(GenerationUnit, changed, { chunk: 100 });
          job.state = rows.every(r => r.state === 'succeeded') ? 'completed' : 'active';
          await save();
          return present();
        }
        check(job.state === 'active', 'Job is not active.');
        const row = rows.find(r => r.unit.unitId === body.unitId);
        check(row, 'Unit unavailable.');
        const unit = await this.lockUnit(tx, job.id, body.unitId);
        unit.revision++;
        if (operation === 'claim') {
          requireInput(key(body.workerId));
          check(row.state === 'ready', 'Unit not ready.');
          unit.state = 'leased';
          unit.workerId = body.workerId;
          unit.lease = randomUUID();
          const [clock] = await tx.query("SELECT clock_timestamp() + interval '5 minutes' AS expiry");
          unit.expiresAt = clock.expiry as Date;
          unit.attempts++;
          await tx.save(unit);
          await save();
          return { lease: unit.lease, expiresAt: unit.expiresAt.toISOString(), unitRevision: unit.revision,
            revision: job.revision, inputRefs: row.spec.inputRefs, effectKey: row.spec.effectKey,
            dependencyResults: rows.filter(r => unit.dependsOn.includes(r.unit.unitId))
              .map(r => ({ unitId: r.unit.unitId, resultRefs: Object.keys(r.unit.resultHashes) })),
            outputContract: row.spec.outputContract };
        }
        const completed = new Set(rows.filter(r => r.state === 'succeeded').map(r => r.unit.unitId));
        check(row.state === 'leased' && unit.lease === body.lease && !row.expired &&
          unit.revision - 1 === body.expectedRevision && unit.dependsOn.every(id => completed.has(id)),
          'Refresh lease, inputs and unit revision.');
        requireInput(['succeeded', 'failed', 'blocked'].includes(body.state) && list(body.resultRefs, ref, 10));
        if (body.decision !== undefined) {
          requireInput(['approved', 'rejected', 'pending'].includes(body.decision) &&
            (body.state === 'blocked' || body.decision === 'approved'));
          unit.decision = body.decision;
        }
        if (body.state === 'succeeded') {
          const hashes = await this.resolveRefs(tx, ownerId, projectId, job.plan.product, body.resultRefs);
          check(body.resultRefs.length > 0 && body.resultRefs.every(r => hashes.get(r)), 'Verify output references.');
          unit.resultHashes = Object.fromEntries(body.resultRefs.map(r => [r, hashes.get(r)!]));
          completed.add(unit.unitId);
        } else requireInput(body.resultRefs.length === 0);
        if (body.usage !== undefined) {
          only(body.usage, metrics);
          for (const [k, n] of Object.entries(body.usage)) {
            requireInput(Number.isSafeInteger(n) && n >= 0 && n <= 1e10);
            unit.usage ??= {};
            unit.usage[k] = (unit.usage[k] ?? 0) + n;
          }
        }
        unit.state = body.state;
        unit.lease = unit.workerId = unit.expiresAt = null;
        if (completed.size === rows.length) job.state = 'completed';
        await tx.save(unit);
        await save();
        return { unitRevision: unit.revision, revision: job.revision,
          readyCount: rows.filter(r => r.state === 'ready' ||
            (r.state === 'pending' && r.unit.dependsOn.every(id => completed.has(id)))).length };
      });
    };
    return internalTx ? run(internalTx) : this.db.transaction(run);
  }
}
