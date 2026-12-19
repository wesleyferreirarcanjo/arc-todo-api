const assert = require('node:assert/strict');
const { Events } = require('../dist/qa-runs/events');
const { Artifacts } = require('../dist/qa-runs/artifacts');

async function check() {
  const state = { branches: [], options: {}, environment: {}, lastSeq: 0 };
  const rows = [];
  const db = {
    save: (_, event) => rows.push(event),
    transaction: (fn) => fn(db),
    findOne: (_, { where }) => (where.userId === 'owner' ? { state } : null),
    find: (_, { where }) => rows.filter((row) => row.seq > where.seq.value),
  };
  const access = { assertProjectAccess: async () => {} };
  const events = new Events(db, access, new Artifacts(db));
  for (let i = 1; i <= 6; i++) {
    const attempt = {
      comparison: { expected: '200', observed: '500' },
      verdict: 'wrong-failure',
      stepId: 'checkout',
      action: i % 2 ? 'click' : 'fill',
      observation: { errors: ['clipped', 'private-value'] },
    };
    const branch = { id: 'guest', persona: 'guest', attempts: [attempt] };
    await events.append(db, { state, id: 'r' }, branch, 'failed', {
      geometry: { width: 800, height: 600, x: 400, y: 150 },
      before: 'secret',
    });
  }
  assert.equal(new Set(rows.map((row) => row.attemptId)).size, 6);
  assert.equal(rows[0].data.geometry.x, 0.5);
  assert.equal(rows[0].data.geometry.y, 0.25);
  assert.equal(rows[1].data.geometry.x, undefined);
  assert.equal(rows[0].data.before, null);
  assert.deepEqual(rows[0].data.errors, ['clipped', 'action']);
  const read = (n) => events.read('p', 'owner', 'r', n);
  state.revision = { workflowId: 'checkout', revision: 3 };
  assert.equal((await read()).state.workflowId, 'checkout');
  assert.equal((await read()).events[0].comparison.observed, '500');
  assert.equal((await read()).events[0].verdict, 'wrong-failure');
  const seen = (await read(0)).events.slice(0, 3);
  for (let i = 0; i < 2; i++) seen.push(...(await read(seen.at(-1).seq)).events);
  assert.deepEqual(
    seen.map((e) => e.seq),
    [1, 2, 3, 4, 5, 6],
  );
  rows.splice(4, 1);
  assert.equal((await read(3)).reload, true);
  await assert.rejects(events.read('p', 'foreign', 'r'));
  await assert.rejects(events.read('p', 'foreign', 'r', 3));
  await assert.rejects(events.artifact('p', 'foreign', 'r', 'bad'));
  assert.equal(await new Artifacts(db).stage(db, 'r', 'unsafe'), null);
}
check().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
