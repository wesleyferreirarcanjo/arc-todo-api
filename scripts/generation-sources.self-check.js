const assert = require('node:assert/strict');
const { randomUUID, createHash } = require('node:crypto');
const { DataSource } = require('typeorm');
const { withCluster } = require('./pg-cluster');
const { GenerationJobs1790902128000 } = require('../dist/migrations/1790902128000-GenerationJobs');
const { GenerationSources1790902129000 } = require('../dist/migrations/1790902129000-GenerationSources');
const { GenerationJob, GenerationUnit } = require('../dist/generation/generation.entity');
const { GenerationService } = require('../dist/generation/generation.service');
const { GenerationAssetsService } = require('../dist/generation/assets.service');

withCluster(async options => {
  const db = new DataSource({ ...options, entities: [GenerationJob, GenerationUnit] });
  await db.initialize();
  try {
    const project = randomUUID(), owner = randomUUID(), runId = randomUUID(), workflow = randomUUID();
    const revision = randomUUID(), env = randomUUID(), event = randomUUID();
    const origin = 'https://demo.test', persona = 'demo', stepId = 'open', branchId = 'A';
    const grants = [{ accountId: persona, workflowId: workflow, origin, operations: ['submit'], reviewedPages: [{ path: '/', mask: [] }] }];
    const state = { options: { browser: 'local' }, environment: { id: env, kind: 'test', origins: [origin], grants, deployedBuild: 'v1' },
      evidencePolicy: { mode: 'all', retentionDays: 30, maxBytes: 1000000 },
      revision: { id: revision, workflowId: workflow, draft: { steps: [{ id: stepId, action: 'click', screenId: 'panel' }] } },
      branches: [{ id: branchId, persona, lease: { capture: { origin }, until: Date.now() + 60000 },
        attempts: [{ authorized: true, stepId, action: 'click' }] }] };
    await db.query(`
      CREATE TABLE users(id uuid PRIMARY KEY);
      CREATE TABLE projects(id uuid PRIMARY KEY);
      CREATE TABLE qa_runs(id uuid PRIMARY KEY, project_id uuid, user_id uuid, active boolean, state jsonb);
      CREATE TABLE qa_environments(id uuid, project_id uuid, kind text, origins text[], deployed_build text, grants jsonb);
      CREATE TABLE qa_evidence_policy(project_id uuid,mode text,retention_days int,max_bytes int);
      CREATE TABLE qa_run_events(run_id uuid, seq int, attempt_id uuid, data jsonb);
      CREATE TABLE qa_run_artifacts(run_id uuid, ref uuid, blob_id uuid, expires timestamptz);
      CREATE TABLE qa_evidence_blobs(id uuid, project_id uuid, digest text);
      CREATE TABLE workflows(id uuid, published_revision int);
      CREATE TABLE workflow_projects(workflow_id uuid, project_id uuid);
      CREATE TABLE workflow_revisions(id uuid, workflow_id uuid, revision int);
      INSERT INTO users VALUES ('${owner}');
      INSERT INTO projects VALUES ('${project}');
      INSERT INTO workflows VALUES ('${workflow}',1);
      INSERT INTO workflow_projects VALUES ('${workflow}','${project}');
      INSERT INTO workflow_revisions VALUES ('${revision}','${workflow}',1);
      INSERT INTO qa_evidence_policy VALUES ('${project}','all',30,1000000);
    `);
    await db.query("INSERT INTO qa_environments VALUES ($1,$2,'test',$3,'v1',$4)", [env, project, [origin], JSON.stringify(grants)]);
    await db.query('INSERT INTO qa_runs VALUES ($1,$2,$3,true,$4)', [runId,project,owner,state]);
    await new GenerationJobs1790902128000().up(db);
    await new GenerationSources1790902129000().up(db);
    const access = { assertProjectAccess: async () => ({}) };
    const jobs = new GenerationService(db, access);
    const assets = new GenerationAssetsService(db, access, jobs, {
      lockMediaQuota: async () => {}, sumCloudflareBytes: async () => 0, isR2Configured: () => true, getR2Bucket: () => 'private',
    });
    const unitId = 'capture';
    const graph = { product: 'demo', scope: { units: [{ unitId, outputContract: 'source' }] }, sourceRefs: [] };
    const call = (op, input) => jobs.execute(owner, project, op, input);
    const { planDigest } = await call('plan', graph);
    const { jobId } = await call('start', { ...graph, planDigest, requestId: 'start' });
    const { lease } = await call('claim', { jobId, unitId, workerId: 'test', requestId: 'claim' });
    const asset = (operation, args) => assets.asset(owner, project, { operation, ...args });
    await asset('bind', { jobId, unitId, lease, requestId: 'bind', metadata: { runId } });
    const meta = { runId, branchId, stepId, origin, consent: true };
    const { authorizationId } = await asset('authorize', { metadata: meta });
    const bytes = Buffer.concat([Buffer.from('1a45dfa3', 'hex'), Buffer.from('webm-V_VP8')]);
    const metadata = { ...meta, purpose: 'footage', mime: 'video/webm', size: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'), persona, revisionId: revision, complete: true,
      durationMs: 500, recordingAllowed: true, sanitized: true };
    const write = { jobId, unitId, authorizationId };
    const prepare = () => asset('prepare', { ...write, metadata, requestId: 'prepare' });
    await assert.rejects(prepare());
    const before = randomUUID(), after = randomUUID();
    for (const id of [before, after]) {
      await db.query("INSERT INTO qa_run_artifacts VALUES ($1,$2,$2,now()+interval '1 hour')", [runId, id]);
      await db.query('INSERT INTO qa_evidence_blobs VALUES ($1,$2,$3)', [id, project, 'a'.repeat(64)]);
    }
    await db.query('INSERT INTO qa_run_events VALUES ($1,1,$2,$3)', [runId, event, { before, after, stepId, branchId, persona,
      screenId: 'panel', action: 'click', at: Date.now(), outcome: 'passed', geometry: { width: 900, height: 700 } }]);
    const { ref } = await prepare();
    const finalize = () => asset('finalize', { ...write, ref, requestId: 'finish' });
    await assert.rejects(finalize());
    const file = { buffer: bytes, mimetype: metadata.mime };
    await assert.rejects(assets.transfer(owner, randomUUID(), ref.slice(6), file));
    await assets.transfer(owner, project, ref.slice(6), file);
    await finalize();
    const fetch = () => asset('fetch', { jobId, ref });
    const handles = await Promise.all([fetch(), fetch()]);
    assert.equal(handles[0].transferPath, handles[1].transferPath);
    const { items } = await assets.sources(owner, project, { scope: { kind: 'capture', runId } });
    const record = { id: event, runId, branchId, kind: 'capture', revision, verification: 'verified',
      contentHash: items[0].contentHash, clipRef: ref };
    const save = r => assets.save(owner, project, { jobId, unitId, lease, requestId: randomUUID(), records: [r] });
    await assert.rejects(save({ ...record, branchId: 'B' }));
    await assert.rejects(save({ ...record, revision: randomUUID() }));
    const { sourceRefs } = await save(record);
    assert.deepEqual((await save(record)).sourceRefs, sourceRefs);
    const preview = () => call('plan', { ...graph, sourceRefs });
    assert.equal((await preview()).counts.changed, 1);
    await db.query("UPDATE qa_environments SET grants='[]'");
    assert.equal((await preview()).counts.blocked, 1);
    await assert.rejects(fetch());
    await db.query('UPDATE qa_environments SET grants=$1', [JSON.stringify(grants)]);
    await db.query("UPDATE qa_run_artifacts SET expires=now()-interval '1 second'");
    await assert.rejects(fetch());
    await db.query("DELETE FROM generation_resources WHERE kind='capture'");
    assert.equal((await preview()).counts.blocked, 1);
  } finally {
    await db.destroy();
  }
}).catch(error => { console.error(error); process.exitCode = 1; });
