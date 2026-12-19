const assert = require('node:assert/strict');
const { Runner } = require('../dist/qa-runs/runner');
const { Decisions } = require('../dist/qa-runs/decisions');
async function check() {
  const rows = [],
    alerts = [],
    events = [];
  const manager = {
    query: async () => [],
    find: async (_, { where }) =>
      rows.filter((row) =>
        [where]
          .flat()
          .some((w) => Object.entries(w).every(([k, v]) => k === 'state' || row[k] === v)),
      ),
    findOne: async (...args) => (await manager.find(...args))[0],
    insert: async (_, batch) => rows.push(...batch),
    save: async (row) => row,
  };
  const db = { transaction: (fn) => fn(manager), manager };
  const access = { assertProjectAccess: async () => ({ organizationId: 'o' }) };
  const stream = { append: async (_, run, b, name) => events.push(name) };
  const restart = () =>
    new Decisions(db, access, stream, { notifyUser: async (id) => alerts.push(id) });
  const env = {
    resolve: async () => ({
      id: 'preview',
      projectId: 'forma',
      deployedBuild: 'a1',
      kind: 'test',
      origins: ['https://forma.test'],
    }),
  };
  const runner = new Runner(
    db,
    access,
    null,
    env,
    { invalidate() {}, authorize: () => 'allow' },
    { revoke() {} },
    null,
    stream,
  );
  let now = Date.now();
  Date.now = () => now;
  const [id] = await runner.start(
    {
      projectId: 'forma',
      userId: 'me',
      goal: 'Verify guest checkout',
      personas: ['guest', 'sibling'],
      environmentRef: 'preview',
      strategy: 'adaptive',
      mode: 'assisted',
    },
    'first',
  );
  const claim = () => runner.claim('worker', ['remote', 'assisted']);
  const finish = (lease, result) =>
    runner.advance(id, lease.branchId, lease.seq, {
      worker: 'worker',
      leaseId: lease.leaseId,
      result,
      tabId: 'tab',
      evidence: { sourceState: 'b'.repeat(64) },
      observation: { state: 'a'.repeat(64), result, errors: [], roles: ['button'] },
    });
  await finish(await claim(), 'reset');
  const first = await claim();
  assert.equal((await finish(first, 'decision')).status, 'decision');
  assert.equal(rows[0].state.branches[0].page.state, 'a'.repeat(64));
  const sibling = await claim();
  assert.notEqual(sibling.branchId, first.branchId);
  await finish(sibling, 'reset');
  const queue = restart();
  const pending = async () => (await queue.pending('forma', 'me')).requests[0];
  const req = await pending();
  assert.deepEqual(req.pageData.roles, ['button']);
  assert.equal((await queue.pending('forma', 'other')).requests.length, 0);
  const answer = () => queue.answer('forma', 'me', req.requestId, req.seq, { action: 'goal' });
  now += 119000;
  await queue.expire();
  assert.equal(alerts.length, 0);
  now += 1000;
  await queue.expire();
  assert.deepEqual(alerts, ['me']);
  now += 1000;
  await restart().expire();
  assert.deepEqual(alerts, ['me']);
  assert.equal((await pending()).status, 'pending-diagnosis');
  assert.ok(events.includes('pending-diagnosis'));
  assert.equal((await answer()).status, 'stale');
  assert.equal((await queue.reclaim('forma', 'me', req.requestId, req.seq)).status, 'accepted');
  const retry = await claim();
  assert.equal(retry.decision, undefined);
  await finish(retry, 'decision');
  const fresh = await pending();
  assert.notEqual(fresh.requestId, req.requestId);
  const accept = () => queue.answer('forma', 'me', fresh.requestId, fresh.seq, { action: 'goal' });
  assert.equal((await accept()).status, 'accepted');
  assert.equal((await accept()).status, 'stale');
  const job = await claim();
  assert.equal(job.decision.action, 'goal');
  const res = await runner.authorize(id, {
    branchId: job.branchId,
    expectedSeq: job.seq,
    worker: 'worker',
    leaseId: job.leaseId,
    operation: 'submit',
    consequence: 'checkout',
    observation: { tabId: 'tab', target: 'buy', state: 'changed', origin: 'https://forma.test' },
  });
  assert.equal(res.decision, 'deny');
  await finish(job, 'decision');
  const stopped = await pending();
  await runner.stop('forma', 'me', id);
  assert.equal(
    (await queue.answer('forma', 'me', stopped.requestId, stopped.seq, { action: 'goal' })).status,
    'stale',
  );
  assert.equal(await pending(), undefined);
  assert.equal(await claim(), null);
}
check().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
