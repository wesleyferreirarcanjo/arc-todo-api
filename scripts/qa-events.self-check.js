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
  const viewport = { width: 1023, height: 780, browser: 'chromium', locale: 'en-US',
    deviceScaleFactor: 1, setupRef: 'guest', zoom: 1 };
  const attempt = { action: 'assert', result: 'passed', stepId: 'buy' };
  const branch = { viewport, attempts: [attempt], persona: 'guest' };
  let baseline;
  const checkpoints = new Events(db, access, {
    stage: async (_, __, image) => image ? 'masked' : null,
    stagePair: async (_, __, frame) => ({ before:null, after:frame.after ? 'masked' : null }),
    baseline: async (_, project, key) => {
      assert.equal(project, 'project');
      return baseline?.key === key ? baseline : undefined;
    },
  });
  const capture = async (findings = [], width = 1023, missing = false) => {
    const bytes = Buffer.alloc(45);
    bytes.writeUInt32BE(width,16);
    bytes.writeUInt32BE(780,20);
    await checkpoints.append(db, { state: { ...state }, id:'r', projectId:'project' },
      { ...branch, viewport: { ...viewport, width } }, 'passed', {
        geometry: { width, height:780 },
        measurement: { browserVersion:'123.0.0.0', findings },
        after: missing ? undefined : bytes.toString('base64'),
      });
    return rows.pop().data.layout;
  };
  const first = await capture();
  assert.equal(first.status,'review');
  baseline = { ...first, revision:1, available:true, ref:'previous', run_id:'old' };
  assert.equal((await capture()).status,'passed');
  assert.equal((await capture([],1024)).status,'review');
  assert.equal((await capture([],1023,true)).status,'review');
  assert.equal((await capture([{kind:'clipped',target:'control-0',actual:85,expected:50}])).status,'failed');
  baseline.digest = 'changed';
  assert.equal((await capture()).status,'changed');
  baseline.available = false;
  assert.equal((await capture()).status,'review');
  const read = (n) => events.read('p', 'owner', 'r', n);
  state.revision = { workflowId: 'checkout', revision: 3 };
  assert.equal((await read()).state.workflowId, 'checkout');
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
