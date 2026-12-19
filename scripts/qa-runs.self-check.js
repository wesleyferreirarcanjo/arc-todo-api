const assert = require('node:assert/strict');
const { Runner } = require('../dist/qa-runs/runner');

async function check() {
  const rows = [];
  const manager = {
    query: async () => [],
    find: async (_, { where }) =>
      rows.filter((row) => Object.entries(where).every(([k, v]) => row[k] === v)),
    findOne: async (...args) => (await manager.find(...args))[0],
    insert: async (_, batch) => rows.push(...batch),
    save: async (row) => row,
  };
  const db = { transaction: (fn) => fn(manager) };
  const revisions = {
    resolve: async (_, __, refs) =>
      refs.map((id) => ({
        id,
        projectId: 'forma',
        workflowId: 'checkout',
        revision: 1,
        draft: {
          entry: 'buy',
          setupRef: 'guest',
          environmentRef: 'preview',
          budgets: { maxSteps: 8, timeoutMs: 300000 },
          steps: [
            { id: 'buy', action: 'click', outcome: { expected: [] }, checkpoint: 'manual', sideEffects: ['order'] },
            { id: 'ok', action: 'pass', outcome: { expected: [] }, sideEffects: [] },
          ],
          edges: [{ from: 'buy', to: 'ok' }],
        },
      })),
  };
  const env = {
    resolve: async () => ({
      id: 'preview',
      projectId: 'forma',
      deployedBuild: 'a1',
      kind: 'production',
      origins: ['https://forma.test'],
      grants: [
        {
          accountId: 'guest',
          workflowId: 'checkout',
          origin: 'https://forma.test',
          operations: ['submit'],
        },
      ],
    }),
  };
  const runner = new Runner(
    db,
    { assertProjectAccess: async () => {} },
    revisions,
    env,
    new (require('../dist/qa-runs/policy').QaPolicy)(),
    { revoke() {} },
  );
  const request = {
    projectId: 'forma',
    userId: 'me',
    revisionRefs: [crypto.randomUUID()],
    personas: ['guest'],
    environmentRef: 'preview',
    strategy: 'strict',
    mode: 'offline',
    supervision: 'autonomous',
  };
  const ids = await runner.start(request, 'first');
  assert.deepEqual(await runner.start(request, 'first'), ids);
  assert.equal(rows.length, 1);
  const claim = () => runner.claim('worker', ['remote', 'offline']);
  const finish = (lease, result) =>
    runner.advance(lease.runId, lease.branchId, lease.seq, {
      leaseId: lease.leaseId,
      worker: 'worker',
      result,
    });
  const reset = await claim();
  assert.equal(reset.step.action, 'reset');
  await finish(reset, 'reset');
  assert.equal(await claim(), null);
  const branch = rows[0].state.branches[0];
  assert.equal(branch.status, 'manual');
  await assert.rejects(finish(reset, 'passed'));
  await runner.checkpoint('forma', 'me', ids[0], branch.id, branch.seq);
  const buy = await claim();
  assert.equal(buy.step.id, 'buy');
  const authorize = () =>
    runner.authorize(buy.runId, {
      worker: 'worker',
      leaseId: buy.leaseId,
      branchId: buy.branchId,
      expectedSeq: buy.seq,
      operation: 'submit',
      consequence: 'create order',
      observation: {
        origin: 'https://forma.test',
        tabId: '1',
        target: 'buy',
        state: 'original',
        consent: true,
        manual: false,
      },
    });
  assert.equal((await authorize()).decision, 'challenge');
  await runner.approve('forma', 'me', ids[0], branch.challenge.id);
  let orders = 0;
  if ((await authorize()).decision === 'allow') orders++;
  assert.equal((await authorize()).decision, 'challenge');
  branch.lease.until = Date.now() - 1;
  if ((await claim())?.step.id === 'buy') orders++;
  assert.equal(orders, 1);
  await assert.rejects(finish(buy, 'passed'));
  assert.equal(branch.status, 'uncertain');
  const [other] = await runner.start(request, 'second');
  const next = await claim();
  assert.equal(next.runId, other);
  await runner.stop('forma', 'me', other);
  await assert.rejects(finish(next, 'reset'));
  assert.equal(await claim(), null);
  await runner.start({ ...request, browser: 'local' }, 'local');
  const target = { workflowId: 'checkout', revision: 1, stepIndex: 0 };
  const local = (worker, changes) =>
    runner.claim(worker, ['local', 'offline'], 'me', { ...target, ...changes });
  assert.equal(await local('tab7', { revision: 2 }), null);
  assert.equal(await local('tab7', { stepIndex: 1 }), null);
  const first = await local('tab7');
  assert.equal(first.step.action, 'reset');
  await runner.advance(first.runId, first.branchId, first.seq,
    { worker: 'tab7', leaseId: first.leaseId, result: 'reset' }, 'me');
  await runner.checkpoint('forma', 'me', first.runId, first.branchId, first.seq + 1);
  assert.equal(await local('tab8'), null);
  assert.equal((await local('tab7')).step.id, 'buy');

  const production = env.resolve;
  env.resolve = async () => ({ ...await production(), kind: 'test' });
  const matrix = { ...request, viewportPlan: { widths: [1024], discover: true } };
  await assert.rejects(runner.start(matrix, 'unsafe'), /approved isolated reset/);
  const resolve = revisions.resolve;
  revisions.resolve = async (...args) => {
    const selected = await resolve(...args);
    selected[0].draft.steps[0] = { id: 'buy', action: 'navigate', outcome: { expected: [] }, sideEffects: [] };
    return selected;
  };
  const [run] = await runner.start(matrix, 'matrix');
  assert.equal(await claim(), null);
  const acquire = () => runner.claim('worker', ['remote', 'offline', 'viewports']);
  const initial = await acquire();
  assert.equal(initial.viewport.width, 1024);
  await finish(initial, 'reset');
  const nav = await acquire();
  await runner.advance(run, nav.branchId, nav.seq, {
    worker: 'worker', leaseId: nav.leaseId, result: 'passed',
    discovery: { widths: [1022, 1023, 1024, 1022], issues: [] },
  });
  const progress = await runner.progress('forma', 'me', run);
  assert.deepEqual(progress.viewportPlan.widths, [1022, 1023, 1024]);
  assert.deepEqual(progress.branches.map(b => b.viewport.width), [1024, 1022, 1023]);
  const end = await acquire();
  await finish(end, 'failed');
  const following = await acquire();
  assert.equal(following.step.action, 'reset');
  assert.equal(following.viewport.width, 1022);
  await runner.stop('forma', 'me', run);
  const stopped = await runner.progress('forma', 'me', run);
  assert.deepEqual(stopped.viewportPlan.skipped.map(s => [s.width, s.reason]), [
    [1022, 'stopped'], [1023, 'stopped'],
  ]);
}
check().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
