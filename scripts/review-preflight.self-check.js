const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { DataSource } = require('typeorm');
const { withCluster } = require('./pg-cluster');
const { QaRun } = require('../dist/qa-runs/qa-run.entity');
const { FixtureLedger } = require('../dist/qa-runs/fixture-ledger.entity');
const { QaSetup } = require('../dist/qa-runs/setup');
const { QaPolicy } = require('../dist/qa-runs/policy');

async function check(db, exercise, owner) {
  const projectId = owner?.projectId ?? randomUUID(), userId = owner?.userId ?? randomUUID(), workflowId = randomUUID();
  const origin = 'https://inbox.test', persona = 'tester', environment = randomUUID();
  const build = 'a'.repeat(40), fixtureRevision = '1', expiresAt = Date.now() + 60000;
  process.env.QA_SECRET_INBOX = randomUUID();
  const env = { projectId, id: environment, origins: [origin], kind: 'test', deployedBuild: build,
    credentialRefs: { tester: 'QA_SECRET_INBOX' },
    grants: [{ workflowId, accountId: persona, origin, operations: ['setup', 'create', 'delete'] }] };
  const revision = { id: randomUUID(), workflowId, projectId, draft: {
    environmentRef: environment, setupRef: 'inbox', personaRefs: [persona],
    steps: [{ id: 'priority', action: 'manual', checkpoint: 'manual' }] } };
  async function launch(profile = 'small', point) {
    const runId = randomUUID(), branchId = randomUUID(), leaseId = randomUUID();
    const decisionId = point?.decisionId ?? randomUUID(), fingerprint = point?.fingerprint ?? randomUUID();
    const binding = { version: 1, decisionId, fingerprint, checkpoint: { persona, environment, workflowId,
      revisionId: revision.id, branchId: 'main', build, fixtureRevision, stepId: 'priority', expectedState: 'inbox' } };
    const isolated = { origin, profile, maxRecords: 4, seed: 42, role: 'agent', permissions: ['read'],
      review: { binding, expiresAt } };
    const branch = { id: branchId, persona, status: 'leased', isolated,
      lease: { id: leaseId, until: expiresAt }, attempts: [{ action: 'reset' }] };
    await db.manager.insert(QaRun, { id: runId, projectId, userId, active: true, requestId: randomUUID(),
      position: 0, fingerprint, createdAt: new Date(), state: { revision, environment: env, branches: [branch] } });
    return { runId, branchId, leaseId, projectId, userId, decisionId, fingerprint, intent: 'start' };
  }

  const records = new Map();
  let opens = 0, writes = 0, retries = 1, override = {}, lost;
  const gateway = { async open(scope, secret) {
    opens++;
    assert.equal(scope.origin, origin);
    assert.equal(secret, process.env.QA_SECRET_INBOX);
    return {
      role: override.role ?? 'agent', permissions: override.permissions ?? ['read'],
      async inspect() {
        if (retries-- > 0) throw Error('transient read');
        return { accountId: persona, build, origin, fixtureRevision, expiresAt,
          visible: [...records.values()].filter(r => r.runId === scope.runId).map(r => r.id), ...override };
      },
      async request(action, key, data, handle) {
        if (action === 'prepare') {
          writes++;
          assert(!records.has(key));
          if (lost !== 'before') records.set(key, { ...scope, key, id: randomUUID(), shared: false });
          if (lost) throw Error(process.env.QA_SECRET_INBOX);
        }
        if (action === 'remove') {
          assert.equal(records.get(key).id, handle);
          assert.equal(records.get(key).runId, scope.runId);
          records.delete(key);
        }
        return records.get(key) ?? null;
      },
    };
  } };
  const setup = new QaSetup(db, { resolve: async () => env }, new QaPolicy(), gateway);
  if (exercise) return exercise({ db, setup, launch, revision, env, origin, records });
  const start = input => setup.prepareReview(input);
  const a = await launch();
  assert.equal((await new QaSetup(db, {}, new QaPolicy()).prepareReview(a)).ready, false);
  assert.equal((await start({ ...a, intent: 'idle' })).ready, false);
  assert.equal((await start({ ...a, userId: randomUUID() })).ready, false);
  await assert.rejects(setup.prepareRun(a));
  assert.equal(opens, 0);
  const one = await start(a);
  assert.equal(one.ready, true);
  assert.equal(one.actualRole, 'agent');
  assert.equal(one.origin, origin);
  assert.equal(one.build, build);
  assert.equal(one.fixtureRevision, fixtureRevision);
  assert.equal(one.expiresAt, expiresAt);
  assert.deepEqual(one.owned, [...records.values()].map(r => r.id));
  assert.deepEqual(await start(a), one);
  assert.equal(writes, 4);
  for (override of [{ role: 'owner' }, { permissions: ['admin'] }, { build: 'old' }, { challenge: true },
    { accountId: 'other' }, { origin: 'https://prod.invalid' }, { fixtureRevision: '2' }, { expiresAt: 1 }]) {
    const result = await start(await launch());
    assert.equal(result.ready, false);
    assert.ok(result.blocker);
  }
  override = {};
  assert.equal((await start({ ...await launch(), taskLink: 'https://prod.invalid/inbox' })).ready, false);
  assert.equal((await start(await launch('empty'))).ready, false);
  assert.equal(writes, 4);
  override = { visible: [] };
  assert.equal((await start(await launch())).ready, false);
  assert.equal(records.size, 4);
  override = {};
  lost = 'before';
  const b = await launch(), before = writes;
  const blocked = await start(b);
  assert.equal(blocked.ready, false);
  assert(!JSON.stringify(blocked).includes(process.env.QA_SECRET_INBOX));
  assert.equal((await start(b)).ready, false);
  assert.equal(writes, before + 1);
  lost = 'after';
  const c = await launch();
  assert.equal((await start(c)).ready, true);
  assert.equal(records.size, 8);
  assert.equal((await start({ ...c, intent: 'cancel' })).ready, false);
  assert.equal(records.size, 4);
  assert.deepEqual(await start(a), one);
  lost = undefined;
  const d = await launch();
  const [first, second] = await Promise.all([start(d), start(d)]);
  assert.equal(first.ready, true);
  assert.deepEqual(second, first);
  assert.equal(records.size, 8);
  await db.query(`UPDATE qa_runs SET state = jsonb_set(state, '{branches,0,lease,until}', '1') WHERE id = $1`, [d.runId]);
  await setup.recover();
  assert.equal(records.size, 4);
  assert.equal((await start(d)).ready, false);
  assert.deepEqual(await start(a), one);
}

module.exports = (exercise, owner) => withCluster(async options => {
  const db = await new DataSource({ ...options, entities: [QaRun, FixtureLedger,
    require('../dist/qa-runs/finding.entity').QaFinding], synchronize: true }).initialize();
  try { await check(db, exercise, owner); } finally { await db.destroy(); }
});
if (require.main === module) module.exports().catch(error => { console.error(error); process.exitCode = 1; });
