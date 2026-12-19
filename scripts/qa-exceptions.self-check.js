const assert = require('node:assert/strict');
const { Runner } = require('../dist/qa-runs/runner');

async function check() {
  const run = {
    id: crypto.randomUUID(),
    projectId: 'forma',
    userId: 'me',
    createdAt: new Date(),
    active: true,
    state: {
      environment: { id: 'qa', kind: 'test', deployedBuild: 'a' },
      revision: {
        revision: 1,
        workflowId: 'checkout',
        draft: {
          steps: [
            { id: 'review', action: 'manual', target: 'Check ZIP' },
            { id: 'ok', action: 'pass' },
          ],
          edges: [{ from: 'review', to: 'ok' }],
        },
      },
      budgets: { maxSteps: 20, timeoutMs: 300000, maxCost: 0 },
      cost: 0,
      options: { mode: 'offline', browser: 'remote', sourceBinding: 'task/1' },
      branches: ['guest', 'other'].map((id) => ({
        id,
        status: 'reset',
        stepId: 'review',
        seq: 0,
        attempts: [],
        approvals: [],
        fixtureHandles: [],
      })),
    },
  };
  const tx = {
    find: async () => [run],
    findOne: async (_, { where }) => (where.userId && where.userId !== 'me' ? null : run),
    save: async () => {},
  };
  const runner = new Runner(
    { manager: tx, transaction: (fn) => fn(tx) },
    { assertProjectAccess: async () => {} },
    null,
    { resolve: async () => run.state.environment },
    { invalidate() {} },
    { revoke() {} },
    null,
    { append: async () => {} },
  );
  const list = () => runner.exceptions.list('forma', 'me');
  assert.deepEqual(await list(), []);
  const claim = () => runner.claim('worker', ['remote', 'offline', 'tab:one']);
  const lease = await claim(),
    state = 'a'.repeat(64);
  await runner.advance(run.id, lease.branchId, lease.seq, {
    worker: 'worker',
    leaseId: lease.leaseId,
    result: 'reset',
    tabId: 'one',
    evidence: { resultState: state },
  });
  const [item] = await list();
  assert.equal((await list()).length, 1);
  assert.equal(item.sourceBinding, 'task/1');
  const other = await claim();
  assert.equal(other.branchId, 'other');
  const open = (user = 'me') => runner.exceptions.open('forma', user, item.exceptionId, {});
  await assert.rejects(open('wrong'));
  assert.equal((await open()).status, 'unavailable');
  await runner.publish(run.id, { branchId: 'guest', worker: 'worker', tabId: 'one', state });
  assert.equal((await open()).prompt, 'Check ZIP');
  const resolve = (tabId = 'one') =>
    runner.exceptions.resolveHuman('forma', 'me', item.exceptionId, {
      expectedSeq: item.seq,
      result: 'confirmed',
      evidenceRefs: ['proof'],
      stateRef: state,
      tabId,
    });
  assert.equal((await resolve('two')).status, 'stale');
  const [b, sibling] = run.state.branches,
    pending = b.human[0],
    until = pending.expiresAt;
  pending.expiresAt = 0;
  assert.equal((await resolve()).status, 'stale');
  pending.expiresAt = until;
  assert.equal((await resolve()).status, 'resumed');
  assert.equal((await resolve()).status, 'stale');
  assert.equal((await open()).status, 'resolved');
  assert.deepEqual(pending.evidenceRefs, ['proof']);
  assert.equal(b.stepId, 'ok');
  assert.equal(b.status, 'ready');
  assert.equal(sibling.lease.id, other.leaseId);
  assert.deepEqual(await list(), []);
  await runner.advance(run.id, other.branchId, other.seq, {
    worker: 'worker',
    leaseId: other.leaseId,
    result: 'reset',
    tabId: 'two',
    evidence: { resultState: state },
  });
  const [second] = await list();
  assert.equal(second.branchId, 'other');
  const next = await claim();
  assert.equal(next.step.id, 'ok');
  assert.equal(next.observed, state);
  await runner.advance(run.id, next.branchId, next.seq, {
    worker: 'worker',
    leaseId: next.leaseId,
    result: 'passed',
    evidenceRef: 'done',
  });
  assert.equal(b.status, 'passed');
  assert.equal((await list()).length, 1);
  await runner.stop('forma', 'me', run.id);
  assert.equal(
    (
      await runner.exceptions.resolveHuman('forma', 'me', second.exceptionId, {
        expectedSeq: second.seq,
        result: 'confirmed',
        tabId: 'two',
        stateRef: state,
      })
    ).status,
    'stopped',
  );
  assert.deepEqual(await list(), []);
}
check().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
