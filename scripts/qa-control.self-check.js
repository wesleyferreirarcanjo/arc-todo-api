const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Runner } = require('../dist/qa-runs/runner');
async function check() {
  const b = {
    id: 'guest',
    persona: 'guest',
    status: 'ready',
    seq: 1,
    stepId: 'zip',
    attempts: [{ worker: 'w', action: 'reset' }],
    fixtureHandles: [],
    approvals: [],
  };
  const environment = {
    id: 'preview',
    kind: 'test',
    origins: ['https://forma.test'],
    deployedBuild: '1',
  };
  const state = {
    branches: [b],
    lastSeq: 1,
    options: { browser: 'remote', mode: 'offline' },
    budgets: { maxSteps: 10, maxRetries: 2, timeoutMs: 60000, maxCost: 1 },
    cost: 0,
    environment,
    revision: { draft: { steps: [{ id: 'zip', action: 'fill', target: 'zip' }], edges: [] } },
  };
  const row = {
    id: randomUUID(),
    projectId: 'p',
    userId: 'u',
    active: true,
    createdAt: new Date(),
    state,
  };
  const tx = {
    findOne: async () => row,
    save: async () => {},
    find: async () => (row.active ? [row] : []),
  };
  let lock = Promise.resolve(),
    revoked = false;
  const db = {
    transaction: (fn) => {
      const result = lock.then(() => fn(tx));
      lock = result.catch(() => {});
      return result;
    },
  };
  const runner = new Runner(
    db,
    {
      assertProjectAccess: async () => {
        if (revoked) throw Error('revoked');
      },
    },
    null,
    { resolve: async () => environment },
    { invalidate() {}, authorize: () => 'allow' },
    { revoke() {} },
    { cleanup: async () => {} },
    { append: async () => state.lastSeq++ },
  );
  const send = (command, args = {}, user = 'u') =>
    runner.control('p', user, row.id, {
      commandId: randomUUID(),
      command,
      expectedSeq: state.lastSeq,
      ...args,
    });
  const claim = () => runner.claim('w', ['remote', 'offline']);
  assert.equal((await send('pause', {}, 'other')).status, 'denied');
  const commandId = randomUUID();
  const race = await Promise.all([send('pause', { commandId }), send('stop')]);
  assert.deepEqual(
    race.map((x) => x.status),
    ['accepted', 'stale'],
  );
  assert.equal((await send('pause', { commandId })).status, 'stale');
  assert.equal(await claim(), null);
  await runner.live('p', 'u', row.id);
  await runner.publish(row.id, {
    worker: 'w',
    branchId: b.id,
    tabId: 'tab',
    state: 'a'.repeat(64),
  });
  const first = await send('take');
  assert.ok(first.leaseId);
  assert.equal((await send('take')).status, 'denied');
  state.control.takeover.until = 0;
  assert.equal((await runner.live('p', 'u', row.id, first.leaseId)).mode, 'paused');
  assert.equal(await claim(), null);
  const second = await send('take');
  assert.equal((await send('release', { leaseId: second.leaseId })).status, 'accepted');
  assert.equal((await send('resume')).status, 'accepted');
  assert.equal(await claim(), null);
  assert.equal((await send('pause')).status, 'accepted');
  const { leaseId } = await send('take');
  assert.ok(leaseId);
  assert.equal(await claim(), null);
  assert.equal((await send('input', { branchId: b.id })).status, 'denied');
  assert.equal((await send('input', { branchId: b.id, leaseId })).status, 'accepted');
  assert.equal(await claim(), null);
  const job = await runner.claim('w', ['remote', 'offline', 'tab:tab']);
  assert.ok(job.manual);
  assert.equal(await claim(), null);
  revoked = true;
  await assert.rejects(
    runner.authorize(row.id, {
      branchId: b.id,
      expectedSeq: job.seq,
      worker: 'w',
      leaseId: job.leaseId,
      operation: 'submit',
      consequence: 'zip',
      observation: {
        origin: environment.origins[0],
        state: 'a'.repeat(64),
        target: 'zip',
        tabId: 'tab',
        consent: true,
        manual: false,
      },
    }),
    /revoked/,
  );
  revoked = false;
  await runner.advance(row.id, b.id, job.seq, {
    worker: 'w',
    leaseId: job.leaseId,
    result: 'retry',
  });
  // A fill cannot be replayed after an uncertain outcome, even during takeover.
  assert.equal(b.status, 'uncertain');
  assert.equal((await send('input', { branchId: b.id, leaseId })).status, 'denied');
  assert.equal((await send('stop')).status, 'accepted');
  assert.equal(await runner.claim('w', ['remote', 'offline', 'tab:tab']), null);
  assert.equal(await claim(), null);
  assert.equal((await runner.live('p', 'u', row.id)).mode, 'stopped');
}
check().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
