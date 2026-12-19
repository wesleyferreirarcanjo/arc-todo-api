const assert = require('node:assert/strict');
const { Events } = require('../dist/qa-runs/events');
const { Artifacts } = require('../dist/qa-runs/artifacts');

async function check() {
  await localEvidence();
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

async function localEvidence() {
  const { Runner } = require('../dist/qa-runs/runner');
  const { QaPolicy } = require('../dist/qa-runs/policy');
  const { buffer } = require('node:stream/consumers');
  const origin = 'https://test.example';
  const reviewedPages = [{ path: '/cart', mask: ['.private'] }];
  const environment = { id: 'env', projectId: 'p', kind: 'test', deployedBuild: 'v1', origins: [origin],
    grants: [{ accountId: 'guest', workflowId: 'wf', origin, operations: ['submit'], reviewedPages }] };
  const worker = 'local:browser:7';
  const branch = { id: 'b', persona: 'guest', status: 'leased', stepId: 'click', seq: 1,
    attempts: [{ stepId: 'click', action: 'click', worker, seq: 1 }],
    lease: { id: 'lease', worker, until: Date.now() + 60000 } };
  const run = { id: crypto.randomUUID(), active: true, userId: 'owner', projectId: 'p',
    state: { environment, options: { browser: 'local' }, budgets: { maxCost: 0 }, cost: 0,
      branches: [branch], revision: { projectId: 'p', workflowId: 'wf', draft: {
        steps: [{ id: 'click', action: 'click' }, { id: 'done', action: 'pass' }],
        edges: [{ from: 'click', to: 'done' }] } } } };
  const rows = [], files = new Map();
  const db = {
    transaction: (fn) => fn(db),
    findOne: (_, { where }) => Object.entries(where).every(([key, value]) => run[key] === value) ? run : null,
    save: (_, row) => { if (row) rows.push(row); },
    query: (sql, [a, b, bytes] = []) => {
      if (sql.startsWith('INSERT')) files.set(b + a, bytes);
      return files.has(a + b) ? [{ pending: files.get(a + b) }] : [];
    },
  };
  const access = { assertProjectAccess: async () => {} };
  const events = new Events(db, access, new Artifacts(db));
  const current = structuredClone(environment);
  const runner = new Runner(db, access, null, { resolve: async () => current }, new QaPolicy(), null, null, events);
  const scope = { branchId: 'b', expectedSeq: 1, worker, leaseId: 'lease' };
  const auth = await runner.authorize(run.id, { ...scope, operation: 'submit', consequence: 'click',
    observation: { origin, target: 'click', state: 'start', tabId: '7', consent: true, manual: false } }, 'owner');
  assert.equal(auth.decision, 'allow');
  const before = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const after = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
  const evidence = { origin, beforePath: '/cart', afterPath: '/cart', maskProfile: 'local-v1', before, after,
    elapsedMs: 23, geometry: { width: 1, height: 1 } };
  const advance = (user = 'owner') => runner.advance(run.id, 'b', 1, { ...scope, result: 'passed', evidence,
    observation: { result: 'passed', state: 'end', errors: [] } }, user);
  await assert.rejects(advance('other'));
  assert.equal(files.size, 0);
  const snapshot = structuredClone(run);
  const result = await advance();
  const { data } = rows[0];
  assert.ok(data.before && data.after && data.before !== data.after);
  assert.deepEqual(auth.reviewedPages, reviewedPages);
  assert.equal(auth.maskProfile, evidence.maskProfile);
  assert.equal(result.evidence.after, data.after);
  assert.equal(data.elapsedMs, 23);
  for (const side of ['before', 'after']) {
    const file = await events.artifact('p', 'owner', run.id, data[side]);
    assert.equal((await buffer(file.getStream())).toString('base64'), evidence[side]);
    await assert.rejects(events.artifact('other', 'owner', run.id, data[side]));
    await assert.rejects(events.artifact('p', 'owner', crypto.randomUUID(), data[side]));
  }
  await assert.rejects(advance(), /Stale lease/);
  assert.equal(rows.length, 1);
  Object.assign(run, structuredClone(snapshot));
  const query = db.query;
  const saved = new Map(files);
  db.query = (sql, params) => {
    if (sql.startsWith('INSERT') && files.size > saved.size)
      throw Object.assign(new Error('disk full'), { code: '53100' });
    if (sql.startsWith('ROLLBACK'))
      for (const key of files.keys()) if (!saved.has(key)) files.delete(key);
    return query(sql, params);
  };
  assert.equal((await advance()).evidence.captureReason, 'storage-full');
  assert.equal(files.size, 2);
  assert.equal(rows.at(-1).data.after, null);
  db.query = query;
  for (const change of [{ origin: origin + '.evil' }, { afterPath: '/private' }, { maskProfile: 'other' },
    { before: 'file.png' }, { after: 'x'.repeat(900001) }, {}]) {
    Object.assign(run, structuredClone(snapshot));
    if (!Object.keys(change).length) current.grants = [];
    const original = { ...evidence };
    Object.assign(evidence, change);
    assert.ok((await advance()).evidence.captureReason);
    Object.assign(evidence, original);
    assert.equal(files.size, 2);
  }
}
