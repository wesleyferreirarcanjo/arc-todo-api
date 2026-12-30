const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { MessageChannel } = require('node:worker_threads');
const { QaCredentials } = require('../dist/qa-runs/credentials');
const { Runner } = require('../dist/qa-runs/runner');
const { QaRun } = require('../dist/qa-runs/qa-run.entity');
const { currentHandoff } = require('../dist/qa-runs/decisions');
const fixture = require('./review-preflight.self-check');

fixture(async ({ db, setup, launch, revision, env, origin, records }) => {
  const runner = new Runner(db, { assertProjectAccess: async () => {} }, null, { resolve: async () => env }, setup.policy, new QaCredentials(), setup);
  const href = origin + '/inbox';
  env.grants[0].operations.push('navigate', 'submit');
  Object.assign(revision.draft, {
    entry: 'search', budgets: { maxSteps: 4, timeoutMs: 10000 },
    steps: ['search', 'priority', 'send'].map((id, i) => ({
      id, action: ['fill', 'manual', 'click'][i], screenId: 'mail', target: id, value: 'fiction',
      checkpoint: i === 1 ? 'manual' : 'none', sideEffects: [], requiresAi: false, preconditions: [],
      outcome: { expected: ['result'], forbidden: ['error'], deadlineMs: 1000 },
    })),
    edges: [{ from: 'search', to: 'priority', condition: 'next' }, { from: 'priority', to: 'send', condition: 'next' }],
  });
  const read = start => db.manager.findOneByOrFail(QaRun, { id: start.runId });
  async function begin() {
    const start = await launch();
    const run = await read(start);
    const b = run.state.branches[0];
    Object.assign(b, { seq: 1, stepId: 'search' });
    b.lease.tabId = '17';
    b.isolated.review.href = href;
    await db.manager.save(run);
    return start;
  }
  const actions = [];
  async function prepare(start, changes = {}) {
    const { port1, port2 } = new MessageChannel();
    port2.on('message', cmd => {
      if (!cmd.stop) actions.push(cmd.step.action);
      port2.postMessage({ id: cmd.id, tabId: '17', visible: true, href, screenId: 'mail',
        persona: 'tester', build: env.deployedBuild, fixtureRevision: '1', stateRef: 'inbox',
        owned: [...records.values()].filter(r => r.runId === start.runId).map(r => r.id),
        facts: ['result'], ...changes });
    });
    try { return await runner.prepareReview(start, port1); }
    finally { port2.close(); }
  }
  const start = await begin();
  const result = await prepare(start);
  assert.equal(result.ready, true);
  const run = await read(start);
  const { token } = result.handoff;
  assert.deepEqual(currentHandoff(run, token, start.userId), result.handoff);
  assert.equal(currentHandoff(run, token, 'other'), null);
  run.state.branches[0].seq++;
  assert.equal(currentHandoff(run, token, start.userId), null);
  assert.equal((await prepare(start)).ready, false);
  assert.deepEqual(actions, ['fill']);
  for (const changes of [{ visible: false }, { screenId: 'other' }, { stateRef: 'wrong' },
    { href: origin + '/other' }, { facts: ['result', 'error'] }, { owned: [] }, { tabId: '18' }]) {
    assert.equal((await prepare(await begin(), changes)).ready, false);
  }
  const expired = await begin();
  const stale = await read(expired);
  stale.state.branches[0].lease.until = 1;
  await db.manager.save(stale);
  const count = actions.length;
  assert.equal((await prepare(expired)).ready, false);
  assert.equal(actions.length, count);
  const concurrent = await begin();
  const both = await Promise.all([prepare(concurrent), prepare(concurrent)]);
  assert.equal(both.filter(x => x.ready).length, 1);
  assert.equal(actions.length, count + 1);
  const frozen = await read(concurrent);
  frozen.state.branches[0].lease.until = 1;
  await db.manager.save(frozen);
  await setup.recover();
  assert.equal((await read(concurrent)).active, false);
  const lost = await begin();
  const { port1, port2 } = new MessageChannel();
  port2.once('message', () => port2.close());
  assert.equal((await runner.prepareReview(lost, port1)).ready, false);
  assert.equal((await prepare(lost)).ready, false);
  for (const command of ['pause', 'take', 'stop']) {
    const taken = await begin();
    assert.equal((await prepare(taken)).ready, true);
    await runner.control(taken.projectId, taken.userId, taken.runId, { command, expectedSeq: 0, commandId: randomUUID() });
    assert.equal((await read(taken)).active, false);
  }
  assert(!actions.includes('click'));
  await setup.prepareReview({ ...start, intent: 'cancel' });
  assert.equal(currentHandoff(await read(start), token, start.userId), null);
}).catch(error => { console.error(error); process.exitCode = 1; });
