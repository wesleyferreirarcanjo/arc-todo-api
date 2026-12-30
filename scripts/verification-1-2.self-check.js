const assert = require('node:assert/strict');
const { Runner } = require('../dist/qa-runs/runner');
const { randomUUID } = require('node:crypto');
const taskId = randomUUID(), userId = randomUUID();
const makeRun = (projectId, epoch) => ({
  id: randomUUID(), projectId, userId, active: true,
  state: {
    verification: { taskId, version: '1', epoch },
    options: { browser: 'remote' },
    branches: [{ id: 'one', status: 'leased', seq: 1, attempts: [{ worker: 'agent' }],
      lease: { worker: 'agent', until: Date.now() + 5000 } }],
    environment: { kind: 'test' },
  },
});
async function check() {
  const stopped = makeRun(randomUUID(), 1);
  const other = makeRun(randomUUID(), 1);
  const tx = { findOne: async (_, { where }) => where.id === stopped.id ? stopped : other };
  const db = { transaction: f => f(tx) };
  const runner = new Runner(db, {}, null, null, null, null, null, null,
    { current: async (_, run) => run.projectId !== stopped.projectId });
  const view = { worker: 'agent', tabId: 'tab', branchId: 'one', state: 'a'.repeat(64) };
  runner.viewers.watch(other.id);
  await assert.rejects(runner.publish(stopped.id, view), /Stale verification/);
  assert.equal(await runner.publish(other.id, view), true);
  const { parkVerification } = require('../dist/qa-runs/control');
  stopped.state.branches[0].lease.writePermitted = true;
  assert.equal(parkVerification(stopped), true);
  assert.equal(stopped.state.branches[0].status, 'uncertain');
  assert.equal(other.active, true);
}
const { DataSource } = require('typeorm');
const { withCluster } = require('./pg-cluster');
const { getDatabaseConfig } = require('../dist/database/database.config');
const { VerificationPolicy } = require('../dist/qa-runs/verification-policy');
const { VerificationPolicy1790902135000 } = require('../dist/migrations/1790902135000-VerificationPolicy');
const { QaRun } = require('../dist/qa-runs/qa-run.entity');
const { QaEnvironment } = require('../dist/qa-runs/environment.entity');

async function integration(options) {
  const db = await new DataSource({ ...options, entities: getDatabaseConfig({ get: () => undefined }).entities }).initialize();
  try {
    await db.query(`CREATE TABLE projects(id uuid PRIMARY KEY, acronym text, updated_at timestamptz);
      CREATE TABLE qa_runs(id uuid PRIMARY KEY, project_id uuid, user_id uuid, request_id text,
        position int, fingerprint text, created_at timestamptz, active boolean, state jsonb);
      CREATE TABLE qa_environments(id uuid PRIMARY KEY, project_id uuid, kind text, origins text[],
        deployed_build text, credential_refs jsonb, grants jsonb);
      CREATE TABLE qa_evidence_policy(project_id uuid, mode text, retention_days int, max_bytes int)`);
    const migration = new VerificationPolicy1790902135000();
    await migration.up(db);
    const projectId = randomUUID(), second = randomUUID();
    await db.query("INSERT INTO projects VALUES ($1,'syn'),($2,'alt')", [projectId, second]);
    const access = {
      assertAdmin: async id => assert.equal(id, userId, 'admin only'),
      assertProjectAccess: async id => assert.equal(id, userId, 'members only'),
    };
    let granted = true;
    const inventory = { read: async (_, id) => ({
      progress: { state: 'running', planRevision: 'test' },
      version: 'v1', repository: 'synthetic', guidedReview: true, granted,
      snapshot: {
        project: { id, acronym: 'syn', active: true, approved: true, ownerId: userId },
        protection: { approved: true, projectId: 'excluded', roots: { 1: 'a', 79: 'b' } },
        snapshotAt: new Date().toISOString(), candidateIds: [taskId],
        tasks: [{ id: taskId, projectId: id, originProjectId: id, ownerId: userId, parentTaskId: null,
          producerTaskId: null, childIds: [], relevant: true, activity: 'idle', status: 'dev_test',
          isBug: false, archivedInCycleId: null }],
      },
    }) };
    const policy = new VerificationPolicy(db, access, inventory);
    const read = () => policy.verificationCapabilities(projectId, userId, taskId);
    assert.equal((await read()).mode, 'classic');
    assert.equal((await read()).progress, null);
    await assert.rejects(policy.board(projectId, randomUUID()), /members only/);
    const enable = { requestId: randomUUID(), expectedEpoch: 0, mode: 'assisted', stopped: false, taskId };
    await assert.rejects(policy.change(projectId, randomUUID(), enable), /admin only/);
    await assert.rejects(new VerificationPolicy(db, access).change(projectId, userId, enable), { status: 403 });
    await policy.change(projectId, userId, enable);
    const { version, epoch, eligibility, canTransition } = await read();
    assert.equal(canTransition, false);
    assert.equal((await policy.verificationCapabilities(second, userId, taskId)).mode, 'classic');
    const workflowId = randomUUID(), id = randomUUID(), origin = 'https://example.test';
    const environment = { id, projectId, kind: 'test', origins: [origin], deployedBuild: 'test',
      credentialRefs: {}, grants: [{ origin, accountId: 'guest', workflowId, operations: ['navigate'] }] };
    await db.manager.insert(QaEnvironment, environment);
    const revision = { id: randomUUID(), projectId, workflowId, draft: {
      setupRef: 'guest', environmentRef: id, entry: 'open', edges: [], steps: [{ id: 'open', action: 'navigate' }],
      budgets: { maxSteps: 5, timeoutMs: 100000 },
    } };
    const runner = new Runner(db, access, { resolve: async () => [revision] },
      { resolve: async () => environment }, {}, {}, null, null, policy);
    const start = { projectId, userId, environmentRef: id, personas: ['guest'], revisionRefs: [revision.id],
      mode: 'offline', strategy: 'strict', verification: { taskId, version, epoch, eligibility } };
    const key = randomUUID();
    const [runId] = await runner.start(start, key);
    assert.deepEqual(await runner.start(start, key), [runId]);
    await assert.rejects(runner.start(start, randomUUID()), /Reconcile/);
    const worker = 'agent', caps = ['remote', 'offline'];
    assert.equal(await runner.claim(worker, caps), null);
    const lease = await runner.claim(worker, [...caps, 'verification-v1']);
    assert.equal(lease.runId, runId);
    const scope = { worker, leaseId: lease.leaseId, branchId: lease.branchId, expectedSeq: lease.seq };
    assert.equal(await runner.verifyLease(runId, scope), true);
    granted = false;
    await assert.rejects(runner.verifyLease(runId, scope), /Stale verification/);
    granted = true;
    await db.manager.update(QaEnvironment, id, { grants: [] });
    await assert.rejects(runner.verifyLease(runId, scope), /Stale verification/);
    await db.manager.update(QaEnvironment, id, { grants: environment.grants });
    const [legacy] = await runner.start({ ...start, verification: undefined }, randomUUID());
    assert.equal((await read()).progress.state, 'running');
    assert.equal((await policy.board(projectId, userId)).affectedRunCount, 1);
    assert.equal((await policy.board(second, userId)).affectedRunCount, 0);
    const stop = { ...enable, stopped: true, requestId: randomUUID(), expectedEpoch: 1 };
    const stopped = await policy.change(projectId, userId, stop);
    assert.deepEqual(await policy.change(projectId, userId, stop), stopped);
    assert.deepEqual(await policy.board(projectId, userId), { ...stopped, available: true, affectedRunCount: 0 });
    assert.equal((await read()).progress, null);
    assert.equal((await db.query('SELECT * FROM verification_policy_audit')).length, 2);
    const parked = await db.manager.findOneBy(QaRun, { id: runId });
    assert.equal(parked.active, false);
    assert.equal(parked.state.control.paused, true);
    assert.equal((await runner.claim(worker, caps)).runId, legacy);
    await assert.rejects(runner.advance(runId, lease.branchId, lease.seq, { ...scope, result: 'reset' }), /Stale verification/);
    await assert.rejects(policy.change(projectId, userId, { ...enable, requestId: randomUUID() }), { status: 409 });
    await policy.change(projectId, userId, { ...enable, requestId: randomUUID(), expectedEpoch: 2, mode: 'automated' });
    assert.equal((await read()).canTransition, false);
    await assert.rejects(runner.advance(runId, lease.branchId, lease.seq, { ...scope, result: 'reset' }), /Stale verification/);
    await assert.rejects(runner.start(start, randomUUID()), /Stale verification/);
    await migration.down(db);
  } finally {
    await db.destroy();
  }
}
check().then(() => withCluster(integration)).catch(error => { console.error(error); process.exitCode = 1; });
