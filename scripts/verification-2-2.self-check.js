// Local review recipe: npm run build && node scripts/verification-2-2.self-check.js
// No site, external credentials or existing database required.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { DataSource } = require('typeorm');
const { withCluster } = require('./pg-cluster');
const { QaRun } = require('../dist/qa-runs/qa-run.entity');
const { FixtureLedger } = require('../dist/qa-runs/fixture-ledger.entity');
const { QaSetup } = require('../dist/qa-runs/setup');
const { QaPolicy } = require('../dist/qa-runs/policy');
const { fixtureDataset } = require('../dist/qa-worker/recipe');

async function check(db) {
  const projectId = randomUUID(), workflowId = randomUUID(), environmentRef = randomUUID();
  const origin = 'https://disposable.test';
  const roles = { customer: ['read'], operator: ['read', 'edit', 'approve'] };
  const env = {
    projectId, id: environmentRef, origins: [origin], kind: 'test', deployedBuild: 'review',
    credentialRefs: { customer: 'QA_SECRET_REVIEW_CUSTOMER', operator: 'QA_SECRET_REVIEW_OPERATOR' },
    grants: Object.keys(roles).map(accountId => ({
      accountId, workflowId, origin, operations: ['setup', 'create', 'delete'],
    })),
  };
  const revision = { id: randomUUID(), workflowId, draft: {
    environmentRef, setupRef: 'review', personaRefs: Object.keys(roles),
  } };
  async function start(persona = 'operator', profile = 'small') {
    const runId = randomUUID(), branchId = randomUUID(), leaseId = randomUUID();
    const isolated = { profile, seed: 42, maxRecords: 100, origin, role: persona, permissions: roles[persona] };
    const branch = { id: branchId, persona, status: 'leased', isolated,
      lease: { id: leaseId, until: Date.now() + 60000 }, attempts: [{ action: 'reset' }] };
    await db.manager.insert(QaRun, { id: runId, projectId, userId: randomUUID(), active: true,
      requestId: randomUUID(), position: 0, fingerprint: 'test', createdAt: new Date(),
      state: { environment: env, revision, branches: [branch] } });
    return { runId, branchId, leaseId };
  }
  const records = new Map();
  let roleOverride, permissionsOverride, interrupt, failRemove;
  const gateway = {
    async open(scope, secret) {
      assert.equal(secret, 'fixture-' + scope.accountId);
      return {
        role: roleOverride ?? scope.accountId, permissions: permissionsOverride ?? roles[scope.accountId],
        async request(action, key, data, handle) {
          const record = records.get(key);
          if (action === 'prepare') {
            assert.equal(record, undefined);
            assert.equal(await db.manager.countBy(FixtureLedger, { key, status: 'reserved' }), 1);
            records.set(key, { ...scope, key, id: randomUUID(), shared: false, data });
            if (interrupt) throw Error('lost reply');
          }
          if (action === 'remove') {
            assert.equal(record.shared, false);
            assert.equal(record.runId, scope.runId);
            assert.equal(record.id, handle);
            records.delete(key);
            if (failRemove) throw Error('interrupted cleanup');
          }
          return records.get(key) ?? null;
        },
      };
    },
  };
  const restart = () => new QaSetup(db, { resolve: async () => env }, new QaPolicy(), gateway);
  const stop = ctx => db.manager.update(QaRun, ctx.runId, { active: false });
  const setup = restart();
  const a = await start(), b = await start();
  assert.equal(typeof setup.prepareRun, 'function');
  delete process.env.QA_SECRET_REVIEW_OPERATOR;
  await assert.rejects(setup.prepareRun(a));
  for (const persona of Object.keys(roles)) process.env[env.credentialRefs[persona]] = 'fixture-' + persona;
  await assert.rejects(setup.prepareRun({ ...a, leaseId: randomUUID() }));
  await assert.rejects(setup.prepare(a.runId, 'review', environmentRef, a.branchId));
  for (const change of [{ origins: ['https://unknown.test'] }, { kind: 'production' }, { grants: [] }]) {
    const original = { ...env };
    Object.assign(env, change);
    await assert.rejects(setup.prepareRun(a));
    Object.assign(env, original);
  }
  roleOverride = 'admin';
  await assert.rejects(setup.prepareRun(a));
  roleOverride = undefined;
  permissionsOverride = ['read', 'edit', 'approve', 'admin'];
  await assert.rejects(setup.prepareRun(a));
  permissionsOverride = undefined;
  assert.equal(records.size, 0);
  const [one, two] = await Promise.all([setup.prepareRun(a), setup.prepareRun(b)]);
  assert.equal(one.actualRole, 'operator');
  assert.equal(one.seed, 42);
  assert.ok(one.owned.length && one.owned.every(id => !two.owned.includes(id)));
  assert.deepEqual(await setup.prepareRun(a), one);
  const data = ctx => [...records.values()].filter(r => r.runId === ctx.runId).map(r => r.data);
  assert.notEqual(data(a)[0].customer, data(b)[0].customer);
  const distribution = ctx => data(ctx).map(({ amountCents, status }) => [amountCents, status]);
  assert.deepEqual(distribution(a), distribution(b));
  assert.deepEqual(one.cleanup.keys, [...records.values()].filter(r => r.runId === a.runId).map(r => r.key));
  assert.equal(data(a).filter(r => r.status === 'pending').length, 1);
  assert.ok(data(a).some(r => r.editable));
  await stop(a);
  failRemove = true;
  assert.ok((await restart().cleanup(one.cleanup.runId)).unresolved.length);
  failRemove = false;
  assert.deepEqual((await restart().cleanup(a.runId)).unresolved, []);
  assert.deepEqual((await restart().cleanup(a.runId)).unresolved, []);
  assert.deepEqual([...records.values()].map(r => r.id), two.owned);
  const c = await start('customer');
  interrupt = true;
  await assert.rejects(setup.prepareRun(c), /lost reply/);
  assert.equal(data(c).length, 1);
  interrupt = false;
  const customer = await restart().prepareRun(c);
  assert.equal(customer.actualRole, 'customer');
  assert.equal(customer.owned.length, data(c).length);
  const shared = [...records.values()].find(r => r.runId === c.runId);
  shared.shared = true;
  await stop(c);
  assert.ok((await restart().cleanup(c.runId)).unresolved.includes(shared.key));
  assert.ok(records.has(shared.key));
  const empty = await start('customer', 'empty');
  assert.deepEqual((await setup.prepareRun(empty)).owned, []);
  const recipe = { seed: 42, maxRecords: 100, extremeCount: 100 };
  const sizes = ['empty', 'small', 'medium', 'large', 'extreme'].map(profile =>
    fixtureDataset({ ...recipe, profile }, b.runId).length);
  assert.ok(sizes.every((n, i) => !i || n > sizes[i - 1]));
  assert.throws(() => fixtureDataset({ ...recipe, profile: 'extreme', maxRecords: 99 }, b.runId));
  assert.throws(() => fixtureDataset({ ...recipe, profile: 'extreme', extremeCount: undefined }, b.runId));
  assert.deepEqual(data(b), fixtureDataset({ ...recipe, profile: 'small' }, b.runId));
  assert.notDeepEqual(data(b), fixtureDataset({ ...recipe, seed: 41, profile: 'small' }, b.runId));
}

withCluster(async options => {
  const db = await new DataSource({ ...options, entities: [QaRun, FixtureLedger], synchronize: true }).initialize();
  try { await check(db); } finally { await db.destroy(); }
}).catch(error => { console.error(error); process.exitCode = 1; });
