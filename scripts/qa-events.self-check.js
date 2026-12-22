const after = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
const before = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const policy = { mode: 'all', retentionDays: 30, maxBytes: 1000 };
const assert = require('node:assert/strict');
const { Events } = require('../dist/qa-runs/events');
const { Artifacts } = require('../dist/qa-runs/artifacts');

async function check() {
  await productionCapture();
  testCapture();
  await localEvidence();
  if (process.env.QA_EVIDENCE_TEST_URL) await quotas();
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
  assert.equal(rows[0].data.captureReason, 'production');
}
check().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

async function productionCapture() {
  const { approveCapture, localEvidence } = require('../dist/qa-runs/local-evidence');
  const origin = 'https://example.org';
  const pages = [{ path: '/list?view=library', mask: ['input'] }];
  const env = { kind: 'production', id: 'env', projectId: 'p', deployedBuild: 'v1', origins: [origin],
    grants: [{ workflowId: 'wf', accountId: 'member', origin, operations: ['navigate'] }] };
  const revision = { id: 'approved', workflowId: 'wf', projectId: 'p' };
  const run = { userId: 'owner', projectId: 'p', state: { environment: env, revision,
    options: { browser: 'local' }, evidencePolicy: policy } };
  const branch = { persona: 'member', lease: { worker: 'local:browser:7' },
    attempts: [{ stepId: 'open', action: 'navigate', authorized: true }] };
  const body = { operation: 'navigate', observation: { origin, tabId: '7', target: 'open' } };
  const grant = () => approveCapture(run, branch, env, body, 'allow');
  const evidence = { origin, beforePath: pages[0].path, afterPath: pages[0].path, maskProfile: 'local-v1', before, after };
  const previous = process.env.QA_PRODUCTION_CAPTURE;
  try {
    process.env.QA_PRODUCTION_CAPTURE = JSON.stringify({ userId: 'owner', environmentId: 'env', origin,
      revisions: { approved: pages } });
    assert.deepEqual(grant()?.reviewedPages, pages);
    const frame = localEvidence(run, branch, env, { evidence });
    assert.equal(frame.after, after);
    const artifacts = new Artifacts(null, { isR2Configured: () => false });
    const tx = { query: () => [{ mode: 'all', retention_days: 30, max_bytes: 1000 }] };
    assert.equal((await artifacts.stagePair(tx, run, frame, 'passed')).captureReason, 'unavailable');
    // Chrome adds an iCCP block when the test window is on a monitor with its own colour profile.
    const profiled = (image) => {
      const bytes = Buffer.from(image, 'base64');
      const chunk = Buffer.concat([Buffer.from([0, 0, 0, 3]), Buffer.from('iCCPicc'), Buffer.alloc(4)]);
      chunk.writeUInt32BE(require('node:zlib').crc32(chunk.subarray(4, -4)), chunk.length - 4);
      return Buffer.concat([bytes.subarray(0, 33), chunk, bytes.subarray(33)]).toString('base64');
    };
    const colour = localEvidence(run, branch, env, { evidence: { ...evidence, before: profiled(before), after: profiled(after) } });
    assert.equal((await artifacts.stagePair(tx, run, colour, 'passed')).captureReason, 'unavailable');
    assert.equal((await artifacts.stagePair(tx, run, evidence, 'passed')).captureReason, 'production');
    assert.equal(approveCapture(run, branch, env, body, 'challenge'), undefined);
    assert.ok(grant());
    run.state.options.browser = 'remote';
    assert.equal(grant(), undefined);
    run.state.options.browser = 'local';
    assert.ok(grant());
    assert.ok(localEvidence(run, branch, env, { evidence: { ...evidence, afterPath: '/private' } }).captureReason);
    run.userId = 'other';
    assert.equal(grant(), undefined);
    run.userId = 'owner';
    revision.id = 'unlisted';
    assert.equal(grant(), undefined);
    revision.id = 'approved';
    assert.ok(grant());
    const every = { mask: [], skip: ['settings'] };
    const config = { userId: 'owner', environmentId: 'env', origin };
    process.env.QA_PRODUCTION_CAPTURE_PAGES = JSON.stringify(every);
    process.env.QA_PRODUCTION_CAPTURE = JSON.stringify(config);
    revision.id = 'unlisted';
    assert.deepEqual(grant()?.reviewedPages, [{ path: '/*', ...every }]);
    const at = (afterPath) => localEvidence(run, branch, env, { evidence: { ...evidence, afterPath } });
    assert.equal(at('/organizations/1?tab=map').after, after);
    for (const path of ['/settings', '/projects/1/Settings/tokens', '//other.org/', undefined])
      assert.equal(at(path).captureReason, 'unapproved');
    run.userId = 'other';
    assert.equal(grant(), undefined);
    run.userId = 'owner';
    process.env.QA_PRODUCTION_CAPTURE = JSON.stringify({ ...config, revisions: { unlisted: pages } });
    assert.deepEqual(grant()?.reviewedPages, pages);
    process.env.QA_PRODUCTION_CAPTURE = JSON.stringify(config);
    process.env.QA_PRODUCTION_CAPTURE_PAGES = JSON.stringify({ mask: [] });
    assert.equal(grant(), undefined);
    delete process.env.QA_PRODUCTION_CAPTURE_PAGES;
    assert.equal(grant(), undefined);
    revision.id = 'approved';
    delete process.env.QA_PRODUCTION_CAPTURE;
    assert.ok(localEvidence(run, branch, env, { evidence }).captureReason);
  } finally {
    delete process.env.QA_PRODUCTION_CAPTURE_PAGES;
    if (previous === undefined) delete process.env.QA_PRODUCTION_CAPTURE;
    else process.env.QA_PRODUCTION_CAPTURE = previous;
  }
}

function testCapture() {
  const { approveCapture } = require('../dist/qa-runs/local-evidence');
  const origin = 'https://test.example';
  const env = { kind: 'test', id: 'env', projectId: 'p', deployedBuild: 'v1', origins: [origin],
    grants: [{ workflowId: 'wf', accountId: 'guest', origin, operations: ['navigate', 'submit'],
      reviewedPages: [{ path: '/', mask: [] }] }] };
  const run = { userId: 'owner', projectId: 'p', state: { environment: env,
    revision: { id: 'r', workflowId: 'wf', projectId: 'p' }, options: { browser: 'local' } } };
  const allowed = (action, operation) => !!approveCapture(run,
    { persona: 'guest', lease: { worker: 'local:browser:7' }, attempts: [{ stepId: 's', action }] }, env,
    { operation, observation: { origin, tabId: '7', target: 's' } }, 'allow');
  for (const action of ['assert', 'pass'])
    assert.deepEqual([allowed(action, 'navigate'), allowed(action, 'submit')], [true, true]);
  assert.deepEqual([allowed('click', 'navigate'), allowed('click', 'submit')], [false, true]);
  assert.deepEqual([allowed('navigate', 'navigate'), allowed('navigate', 'submit')], [true, false]);
}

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
    state: { environment, evidencePolicy: policy, options: { browser: 'local' }, budgets: { maxCost: 0 }, cost: 0,
      branches: [branch], revision: { projectId: 'p', workflowId: 'wf', draft: {
        steps: [{ id: 'click', action: 'click' }, { id: 'done', action: 'pass' }],
        edges: [{ from: 'click', to: 'done' }] } } } };
  const rows = [], files = new Map(), blobs = new Map();
  const db = {
    transaction: (fn) => fn(db),
    findOne: (_, { where }) => Object.entries(where).every(([key, value]) => run[key] === value) ? run : null,
    save: (_, row) => { if (row) rows.push(row); },
    query: (sql, [a, b, id, , bytes] = []) => {
      if (sql.includes('FROM qa_evidence_policy')) return [{ mode: 'all', retention_days: 30, max_bytes: 1000 }];
      if (sql.includes('AS used')) return [{ used: 0 }];
      if (sql.startsWith('INSERT INTO qa_evidence_blobs')) blobs.set(a, bytes);
      if (sql.startsWith('INSERT INTO qa_run_artifacts')) files.set(b + a, blobs.get(id));
      return files.has(a + b) ? [{ pending: files.get(a + b) }] : [];
    },
  };
  const access = { assertProjectAccess: async () => {} };
  const events = new Events(db, access, new Artifacts(db, {
    getR2Bucket: () => 'media', isR2Configured: () => true,
    lockMediaQuota: async () => {}, sumCloudflareBytes: async () => 0,
  }));
  const current = structuredClone(environment);
  const runner = new Runner(db, access, null, { resolve: async () => current }, new QaPolicy(), { revoke() {} }, null, events);
  const scope = { branchId: 'b', expectedSeq: 1, worker, leaseId: 'lease' };
  const auth = await runner.authorize(run.id, { ...scope, operation: 'submit', consequence: 'click',
    observation: { origin, target: 'click', state: 'start', tabId: '7', consent: true, manual: false } }, 'owner');
  assert.equal(auth.decision, 'allow');
  assert.deepEqual(auth.evidencePolicy, policy);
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
  const terminal = structuredClone(snapshot);
  const last = terminal.state.branches[0];
  last.stepId = last.attempts[0].stepId = 'done';
  last.attempts[0].action = 'pass';
  Object.assign(run, terminal);
  const complete = await advance();
  assert.equal(complete.status, 'passed');
  assert.equal(last.attempts[0].evidenceRef, complete.evidence.after);
  rows.pop();
  files.delete(run.id + complete.evidence.before);
  files.delete(run.id + complete.evidence.after);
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

// Run against disposable PostgreSQL with QA_EVIDENCE_TEST_URL. Each check owns its schema.
async function quotas() {
  const { DataSource } = require('typeorm');
  const { QaEvidence1790902113000 } = require('../dist/migrations/1790902113000-QaEvidence');
  const schema = 'evidence_' + crypto.randomUUID().replaceAll('-', '');
  const db = await new DataSource({ type: 'postgres', url: process.env.QA_EVIDENCE_TEST_URL,
    extra: { options: '-c search_path=' + schema } }).initialize();
  const migration = new QaEvidence1790902113000();
  const objects = new Map();
  const { MinioStorageService } = require('../dist/storage/minio-storage.service');
  const storage = new MinioStorageService(null, db);
  storage.isR2Configured = () => true;
  storage.putObject = (key, bytes, type, bucket) => objects.set(bucket + '/' + key, bytes);
  storage.deleteObject = (key, bucket) => objects.delete(bucket + '/' + key);
  storage.getObjectStream = (key, bucket) => ({
    stream: require('node:stream').Readable.from(objects.get(bucket + '/' + key)),
  });
  try {
    await db.query('CREATE SCHEMA ' + schema);
    await db.query(`CREATE TABLE projects(id uuid PRIMARY KEY);
      CREATE TABLE task_evidence(bucket text, size_bytes bigint);
      CREATE TABLE project_videos(files jsonb);
      CREATE TABLE project_design_assets(bucket text, size_bytes int);
      CREATE TABLE project_design_presentations(bucket text, size_bytes bigint);
      CREATE TABLE qa_runs(id uuid PRIMARY KEY, project_id uuid);
      CREATE TABLE qa_run_artifacts(ref uuid PRIMARY KEY,run_id uuid,pending bytea,expires timestamptz)`);
    await migration.up(db);
    const { WorkflowR21790902117000 } = require('../dist/migrations/1790902117000-WorkflowR2');
    await new WorkflowR21790902117000().up(db);
    const access = { assertAdmin: u => assert.equal(u, 'admin'), assertProjectAccess: () => {} };
    const artifacts = new Artifacts(db, storage);
    const events = new Events(db, access, artifacts);
    const project = crypto.randomUUID(), other = crypto.randomUUID();
    await db.query('INSERT INTO projects VALUES ($1),($2)', [project, other]);
    const configure = (p, input) => events.setEvidencePolicy(p, 'admin', input);
    await assert.rejects(events.setEvidencePolicy(project, 'reader', policy));
    for (const maxBytes of [0, -1, Infinity, 1.5, '500', null])
      await assert.rejects(configure(project, { maxBytes }));
    const maxBytes = Buffer.from(before, 'base64').length;
    const start = async projectId => {
      const id = crypto.randomUUID();
      await db.query('INSERT INTO qa_runs VALUES ($1,$2)', [id, projectId]);
      const evidencePolicy = await events.evidencePolicy(projectId, 'admin');
      return { id, projectId, state: { evidencePolicy, environment: { kind: 'test' }, options: { browser: 'local' } } };
    };
    const upload = (run, image, second = image, outcome = 'passed') => db.transaction(tx =>
      artifacts.stagePair(tx, run, { before: image, after: second }, outcome));
    const unconfigured = await start(project);
    for (const p of [project, other]) await configure(p, { maxBytes });
    assert.equal((await upload(unconfigured, before)).captureReason, 'off');
    const a = await start(project), b = await start(project);
    await db.query('INSERT INTO task_evidence VALUES ($1,$2)', [storage.getR2Bucket(), 9900000000 - maxBytes]);
    assert.equal((await upload(a, before)).captureReason, 'storage-full');
    await db.query('DELETE FROM task_evidence');
    assert.equal((await upload(a, before, after)).captureReason, 'storage-full');
    assert.equal((await events.evidencePolicy(project, 'admin')).usedBytes, 0);
    const results = await Promise.all([upload(a, before), upload(b, after)]);
    const winner = results.findIndex(r => r.before);
    assert.ok(winner >= 0);
    assert.equal(results[1 - winner].captureReason, 'storage-full');
    const pair = results[winner], owner = [a, b][winner];
    assert.notEqual(pair.before, pair.after);
    assert.equal((await events.evidencePolicy(project, 'admin')).usedBytes, maxBytes);
    await configure(project, { mode: 'failures', maxBytes });
    assert.equal((await upload(owner, before)).captureReason, 'failures-only');
    const pinned = await start(project);
    await configure(project, { maxBytes });
    assert.equal((await upload(pinned, before)).captureReason, 'failures-only');
    await configure(project, { mode: 'off' });
    assert.equal((await upload(owner, before)).captureReason, 'off');
    const isolated = await start(other);
    await configure(other, { maxBytes, retentionDays: 1 });
    const foreignPair = await upload(isolated, [before, after][winner]);
    const [expiry] = await db.query(`SELECT expires BETWEEN now()+interval '23 hours' AND now()+interval '1 day' AS ok
      FROM qa_run_artifacts WHERE ref=$1`, [foreignPair.before]);
    assert.equal(expiry.ok, true);
    await artifacts.flush();
    assert.equal(objects.size, 2);
    assert.ok([...objects.keys()].every(key => key.startsWith(storage.getR2Bucket() + '/qa-runs/')));
    assert.equal(await storage.sumCloudflareBytes(), 2 * maxBytes);
    const restarted = new Artifacts(db, storage);
    await migration.down(db);
    await migration.up(db);
    await assert.rejects(restarted.get(isolated.id, pair.after));
    for (const ref of [pair.before, pair.after]) {
      await db.query('UPDATE qa_run_artifacts SET expires=now() WHERE ref=$1', [ref]);
      await restarted.flush();
      await assert.rejects(restarted.get(owner.id, ref));
      if (ref === pair.before) {
        assert.equal(objects.size, 2);
        await restarted.get(owner.id, pair.after);
      }
    }
    assert.equal(objects.size, 1);
    assert.equal(await storage.sumCloudflareBytes(), maxBytes);
    assert.equal((await events.evidencePolicy(project, 'admin')).usedBytes, 0);
  } finally {
    await db.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    await db.destroy();
  }
}
