import { isUUID } from 'class-validator';
import { randomUUID } from 'node:crypto';
import { EntityManager } from 'typeorm';
import { effectivePolicy, projectPolicy } from '../qa-runs/evidence-policy';
import type { RunState } from '../qa-runs/run-state';
import type { QaEnvironment } from '../qa-runs/environment.entity';
import { digest, key, only, ref, requireInput } from './plan';
import type { GenerationService } from './generation.service';

export const sha = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export function validateCode(locator: string, excerpt = '') {
  requireInput(typeof locator === 'string' && locator.length <= 240 &&
    locator.split('/').every(s => /^[\w.-]+$/.test(s) && !/^(\.|\.\.|\.git|\.env.*|.*\.(pem|key|pfx))$/i.test(s)) &&
    typeof excerpt === 'string' && excerpt.length <= 2048 &&
    !/password|secret|token\s*[:=]|api[_-]?key|bearer\s|private key|:\/\/[^\s/]+@/i.test(excerpt));
}

export function captureRecord(event: Record<string, any>, live: boolean, filmed = false) {
  const { branchId, persona, stepId, screenId, action, sourceState, resultState, geometry, viewport, at } = event;
  const reason = !live ? 'expired-or-denied' : event.captureReason || (
    event.outcome !== 'passed' || event.errors?.length ? 'unsafe-or-interrupted' :
    !['navigate', 'click', 'select', 'check', 'assert', 'wait', ...(filmed ? ['fill'] : [])].includes(action)
      ? 'sensitive-or-unvisited' :
    !isUUID(event.before) || !isUUID(event.after) || !sha(sourceState) || !sha(resultState) ||
      !screenId || !(viewport || geometry) ? 'incomplete-pair' : undefined);
  const { width, height } = viewport ?? geometry ?? {};
  return { branchId, persona, stepId, screenId, action, at, viewport: { width, height },
    locale: viewport?.locale ?? null, theme: viewport?.theme ?? null,
    masked: !reason, reason, ...(!reason && { sourceState, resultState, before: event.before, after: event.after,
      point: geometry?.x != null ? { x: geometry.x, y: geometry.y } : undefined }) };
}

export async function runContext(tx: EntityManager, owner: string, project: string, runId: string) {
  if (!isUUID(runId)) return;
  const [row] = await tx.query(`SELECT q.state,q.active,e.id,e.kind,e.origins,e.deployed_build,e.grants
    FROM qa_runs q JOIN qa_environments e ON e.id::text=q.state->'environment'->>'id' AND e.project_id=q.project_id
    JOIN workflow_projects p ON p.project_id=q.project_id AND p.workflow_id::text=q.state->'revision'->>'workflowId'
    JOIN workflows w ON w.id=p.workflow_id JOIN workflow_revisions r ON r.workflow_id=w.id
    AND r.revision=w.published_revision AND r.id::text=q.state->'revision'->>'id'
    WHERE q.id=$1 AND q.user_id=$2 AND q.project_id=$3 FOR SHARE`, [runId, owner, project]);
  if (!row) return;
  const state: RunState = row.state;
  const { environment, revision } = state;
  const policy = effectivePolicy(await projectPolicy(tx, project), state.evidencePolicy);
  if (!revision || policy.mode !== 'all' || state.options.browser !== 'local' ||
      row.kind !== 'test' || environment.kind !== 'test' || environment.deployedBuild !== row.deployed_build) return;
  const allowed = (persona: string, origin?: string) => environment.grants.some(g =>
    g.accountId === persona && g.workflowId === revision.workflowId && (!origin || g.origin === origin) &&
    environment.origins.includes(g.origin) && row.origins.includes(g.origin) &&
    g.reviewedPages?.length && row.grants.some((live: QaEnvironment['grants'][number]) => digest(live) === digest(g)));
  const films = (persona: string, origin: string) => allowed(persona, origin) && environment.grants.some(g =>
    g.film && g.accountId === persona && g.workflowId === revision.workflowId && g.origin === origin);
  // For a record without an origin: every grant of this persona must film, or typing stays out.
  const filmsAll = (persona: string) => {
    const grants = environment.grants.filter(g => g.accountId === persona && g.workflowId === revision.workflowId);
    return grants.length > 0 && grants.every(g => g.film);
  };
  return { state, revision, policy, allowed, films, filmsAll, active: row.active, sameGrants: digest(environment.grants) === digest(row.grants) };
}

export async function visits(tx: EntityManager, owner: string, project: string, runId: string) {
  const run = await runContext(tx, owner, project, runId);
  if (!run) return [];
  const rows: { data: Record<string, any>; seq: number; id: string; before: string; after: string }[] =
    await tx.query(`SELECT e.data,e.seq,e.attempt_id id,b.digest AS before,a.digest AS after
    FROM qa_run_events e
    LEFT JOIN qa_run_artifacts x ON x.run_id=e.run_id AND x.ref::text=e.data->>'before' AND x.expires>now()
    LEFT JOIN qa_run_artifacts y ON y.run_id=e.run_id AND y.ref::text=e.data->>'after' AND y.expires>now()
    LEFT JOIN qa_evidence_blobs b ON b.id=x.blob_id AND b.project_id=$2
    LEFT JOIN qa_evidence_blobs a ON a.id=y.blob_id AND a.project_id=$2
    WHERE e.run_id=$1 ORDER BY e.seq`, [runId, project]);
  return rows.filter(({ data }) => run.revision.draft.steps.some(s => s.id === data.stepId && s.action === data.action && !['pass', 'fail'].includes(s.action))).map(({ data, seq, id, before, after }) => {
    const branch = run.state.branches.find(b => b.id === data.branchId && b.persona === data.persona);
    const step = run.revision.draft.steps.find(s => s.id === data.stepId && s.screenId === data.screenId && s.action === data.action);
    const live = !!(before && after && branch && step && run.allowed(branch.persona) &&
      run.sameGrants &&
      data.at > Date.now() - run.policy.retentionDays * 86400000);
    const record = captureRecord({ ...data, sourceState: data.sourceState ?? before, resultState: data.resultState ?? after }, live,
      run.filmsAll(data.persona));
    const revision = run.revision.id;
    const capture = { ...record, revisionId: revision, runId, seq };
    return { id, revision, contentHash: digest(capture), capture };
  });
}

export const catalogQueries = {
  diagram: 'SELECT id, title, (extract(epoch FROM updated_at)*1000000)::bigint::text AS revision, updated_at FROM project_diagrams WHERE project_id=$1',
  design: `SELECT p.id, p.name AS title, p.version::text AS revision, p.updated_at FROM project_design_pages p
    JOIN project_designs d ON d.id=p.design_id WHERE d.project_id=$1`,
  workflow: `SELECT w.id, r.draft->>'journey' AS title, r.id::text AS revision, r.created_at AS updated_at
    FROM workflows w JOIN workflow_projects p ON p.workflow_id=w.id
    JOIN workflow_revisions r ON r.workflow_id=w.id AND r.revision=w.published_revision WHERE p.project_id=$1`,
};
type Catalog = keyof typeof catalogQueries;
export function catalogRow(row: { id: string; title: string; revision: string; updated_at: Date }) {
  const { id, title, revision, updated_at: updatedAt } = row;
  return { id, title, revision, updatedAt, contentHash: digest({ id, title, revision }) };
}

export interface SourceRecord {
  kind: 'code' | 'okf' | Catalog | 'capture';
  locator?: string;
  id: string;
  revision: string;
  contentHash: string;
  verification: 'verified' | 'missing';
  excerpt?: string;
  runId: string;
  branchId: string;
  clipRef?: string;
}
export async function liveSource(tx: EntityManager, owner: string, project: string, record: SourceRecord) {
  if (record.kind === 'capture') {
    const visit = (await visits(tx, owner, project, record.runId)).find(v => v.id === record.id);
    return visit?.capture.masked && visit.revision === record.revision && visit.contentHash === record.contentHash &&
      visit.capture.branchId === record.branchId ? visit.capture : undefined;
  }
  if (Object.prototype.hasOwnProperty.call(catalogQueries, record.kind)) {
    if (!isUUID(record.id)) return;
    const [row] = await tx.query(`SELECT * FROM (${catalogQueries[record.kind as Catalog]}) s WHERE id=$2 FOR SHARE`,
      [project, record.id]);
    return row && row.revision === record.revision && catalogRow(row).contentHash === record.contentHash;
  }
  return true;
}

export async function saveRecords(tx: EntityManager, owner: string, project: string, jobId: string,
                                  unitId: string, records: SourceRecord[]) {
  requireInput(Array.isArray(records) && records.length > 0 && records.length <= 20);
  const [{ product }] = await tx.query("SELECT plan->>'product' AS product FROM generation_jobs WHERE id=$1", [jobId]);
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [[owner, project, product].join(':')]);
  const sourceRefs: string[] = [], gaps: string[] = [];
  for (const record of records) {
    only(record, ['kind', 'locator', 'id', 'revision', 'contentHash', 'verification', 'excerpt', 'runId', 'branchId', 'clipRef']);
    const { locator, kind, verification, revision, contentHash } = record;
    const id = randomUUID();
    const hashes: Record<string, string> = {};
    let capture;
    if (kind === 'code' || kind === 'okf') {
      only(record, ['kind', 'locator', 'revision', 'contentHash', 'verification', 'excerpt']);
      validateCode(locator!, record.excerpt);
      requireInput(verification === 'verified' || verification === 'missing');
      await tx.query(`UPDATE generation_resources r SET state='superseded' FROM generation_jobs j
        WHERE j.id=r.job_id AND j.owner_id=$1 AND j.project_id=$2 AND r.kind=$3
          AND j.plan->>'product'=$8 AND r.metadata->>'locator'=$4 AND r.state IN ('ready','missing') AND
          ($5::text='missing' OR r.metadata->>'contentHash' IS DISTINCT FROM $6 OR r.metadata->>'revision' IS DISTINCT FROM $7)`,
        [owner, project, kind, locator, verification, contentHash, revision, product]);
      if (verification === 'missing') gaps.push(locator!);
    } else {
      requireInput(Object.prototype.hasOwnProperty.call(catalogQueries, kind) || kind === 'capture');
      only(record, ['kind','id','revision','contentHash','verification', ...(kind === 'capture' ? ['runId','branchId','clipRef'] : [])]);
      const live = await liveSource(tx, owner, project, record);
      requireInput(live && verification === 'verified');
      if (kind === 'capture') {
        capture = live;
        if (record.clipRef) {
          requireInput(record.clipRef.startsWith('asset:') && isUUID(record.clipRef.slice(6)));
          const [clip] = await tx.query(`SELECT r.metadata FROM generation_resources r JOIN generation_jobs j ON j.id=r.job_id
            WHERE r.id=$1 AND j.owner_id=$2 AND j.project_id=$3 AND r.state='ready' AND r.expires>now()`,
            [record.clipRef.slice(6), owner, project]);
          requireInput(clip?.metadata.eventId === record.id && clip.metadata.runId === record.runId);
          hashes[record.clipRef] = digest(clip.metadata);
          capture = { ...live, clipRef: record.clipRef, startMs: 0, endMs: clip.metadata.durationMs };
        }
      }
    }
    requireInput(verification === 'missing' || (key(revision) && sha(contentHash)));
    const metadata = { ...record, capture };
    const [existing] = await tx.query(`SELECT r.id FROM generation_resources r JOIN generation_jobs j ON r.job_id=j.id
      WHERE j.owner_id=$1 AND j.project_id=$2 AND j.plan->>'product'=$3 AND r.state='ready' AND r.expires>now()
      AND r.metadata=$4::jsonb AND r.hashes=$5::jsonb LIMIT 1`, [owner, project, product, metadata, hashes]);
    if (existing) {
      sourceRefs.push('source:' + existing.id);
      continue;
    }
    await tx.query(`INSERT INTO generation_resources(id,job_id,unit_id,kind,metadata,hashes,expires,state)
      VALUES($1,$2,$3,$4,$5,$6,now()+interval '30 days',$7)`,
      [id, jobId, unitId, kind, metadata, hashes, verification === 'missing' ? 'missing' : 'ready']);
    if (verification === 'verified') sourceRefs.push('source:' + id);
  }
  return { sourceRefs, gaps };
}

export async function resource(tx: EntityManager, owner: string, project: string, value: string) {
  if (!ref(value) || !isUUID(value.split(':')[1])) return;
  const [row] = await tx.query(`SELECT r.id,r.kind,r.metadata,r.hashes,r.bucket,r.object_key,r.expires,j.plan->>'product' AS product
    FROM generation_resources r JOIN generation_jobs j ON j.id=r.job_id
    WHERE r.id=$1 AND j.owner_id=$2 AND j.project_id=$3 AND r.expires>clock_timestamp() AND r.state='ready'
    FOR SHARE OF r`, [value.split(':')[1], owner, project]);
  if (row && value === (row.bucket ? 'asset:' : 'source:') + row.id) return row;
}

export async function auditEnvironment(tx: EntityManager, project: string, scope: { environmentId: string; origin: string; persona: string }) {
    const [env] = await tx.query(`SELECT grants, deployed_build FROM qa_environments
      WHERE project_id=$1 AND id=$2 AND kind='test' AND $3=ANY(origins) FOR SHARE`,
      [project, scope.environmentId, scope.origin]);
    const policy = await projectPolicy(tx, project);
    const grants: QaEnvironment['grants'] = env?.grants ?? [];
    const pages = grants.filter(g => g.accountId === scope.persona && g.origin === scope.origin &&
      g.operations.includes('navigate')).flatMap(g => g.reviewedPages ?? []).filter(p => Array.isArray(p.mask));
    return { pages, policy, hash: digest({env, policy}) };
  }

export async function resolveResources(service: GenerationService, tx: EntityManager, owner: string,
  project: string, refs: string[], hashes: Map<string, string>, depth: number) {
  if (depth > 20) return;
  for (const value of new Set(refs.filter(r => /^(source|asset):/.test(r)))) {
    const row = await resource(tx, owner, project, value);
    if (!row || !await liveSource(tx, owner, project, row.metadata)) continue;
    const audit = row.metadata.auditScope;
    if (audit && (await auditEnvironment(tx,project,audit)).hash !== audit.environmentHash) continue;
    if (row.kind === 'footage') {
      const visit = (await visits(tx, owner, project, row.metadata.runId)).find(v => v.id === row.metadata.eventId);
      if (!visit?.capture.masked || visit.contentHash !== row.metadata.visitHash) continue;
    }
    const deps = Object.keys(row.hashes);
    if (deps.length) {
      const current = await service.resolveRefs(tx, owner, project, row.product, deps, depth + 1);
      if (deps.some(k => current.get(k) !== row.hashes[k])) continue;
    }
    hashes.set(value, digest(row.metadata));
  }
}
