const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { DataSource } = require('typeorm');
const { withCluster } = require('./pg-cluster');
const { GenerationJobs1790902128000 } = require('../dist/migrations/1790902128000-GenerationJobs');
const { GenerationJob, GenerationUnit } = require('../dist/generation/generation.entity');
const { GenerationService } = require('../dist/generation/generation.service');

withCluster(async options => {
  const db = new DataSource({ ...options, entities: [GenerationJob, GenerationUnit] });
  await db.initialize();
  try {
    const project = randomUUID(), owner = randomUUID(), source = randomUUID(), output = randomUUID();
    await db.query(`
      CREATE TABLE users(id uuid PRIMARY KEY);
      CREATE TABLE projects(id uuid PRIMARY KEY);
      CREATE TABLE tasks(id uuid PRIMARY KEY, project_id uuid, updated_at timestamptz DEFAULT now());
      INSERT INTO users VALUES ('${owner}');
      INSERT INTO projects VALUES ('${project}');
      INSERT INTO tasks(id, project_id) VALUES ('${source}', '${project}'), ('${output}', '${project}');
    `);
    await new GenerationJobs1790902128000().up(db);
    let member = true;
    const access = { assertProjectAccess: async () => assert.ok(member, 'access denied') };
    let service = new GenerationService(db, access);
    const call = (op, data) => service.execute(owner, project, op, data);
    const graph = { product: 'arc', scope: { units: [
      { unitId: 'A', outputContract: 'draft' }, { unitId: 'B', dependsOn: ['A'], outputContract: 'draft' },
      { unitId: 'C', inputRefs: [], outputContract: 'draft' },
    ] }, sourceRefs: ['task:' + source] };
    const page = await call('plan', { ...graph, scope: { units: Array.from({ length: 1000 },
      (_, i) => ({ unitId: 'unit-' + i, outputContract: 'draft' })) } });
    assert.equal(page.units.length, 10);
    assert.equal(page.next, '10');
    assert.equal(await db.manager.count(GenerationJob), 0);
    const { planDigest } = await call('plan', graph);
    const start = { ...graph, planDigest, requestId: 'start' };
    const job = await call('start', start);
    assert.deepEqual(await call('start', start), job);
    const { jobId } = job;
    await assert.rejects(service.execute(randomUUID(), project, 'status', { jobId }), /unavailable/);
    const claim = (unitId, requestId) => call('claim', { jobId, unitId, requestId, workerId: requestId });
    await assert.rejects(claim('B', 'early'), /not ready/);
    const both = await Promise.allSettled([claim('A', 'one'), claim('A', 'two')]);
    assert.equal(both.filter(x => x.status === 'fulfilled').length, 1);
    const first = both.find(x => x.status === 'fulfilled').value;
    await db.query("UPDATE generation_units SET expires_at=now() - interval '1 second' WHERE unit_id='A'");
    const winner = await claim('A', 'three');
    await assert.rejects(claim('C', 'three'), /already used/);
    const finish = (unitId, { lease, unitRevision }, requestId) => call('checkpoint', {
      jobId, unitId, lease, expectedRevision: unitRevision, requestId, state: 'succeeded',
      resultRefs: ['task:' + output], usage: { reportedTokens: 11 },
    });
    await assert.rejects(finish('A', first, 'late'), /lease/);
    const other = await claim('C', 'other');
    const [done] = await Promise.all([finish('A', winner, 'done'), finish('C', other, 'doneC')]);
    assert.deepEqual(await finish('A', winner, 'done'), done);
    await assert.rejects(finish('A', winner, 'double'), /lease/);
    const b = await claim('B', 'b');
    const canceled = await call('cancel', { jobId, requestId: 'stop' });
    await assert.rejects(finish('B', b, 'after'), /not active/);
    const before = await call('status', { jobId });
    await db.destroy();
    await db.initialize();
    service = new GenerationService(db, access);
    assert.deepEqual(await call('status', { jobId }), before);
    assert.equal(before.usage.reportedTokens, null);
    const resumed = await call('resume', { jobId, requestId: 'resume', expectedRevision: canceled.revision });
    assert.deepEqual(resumed.readyIds, ['B']);
    await assert.rejects(finish('B', b, 'lateB'), /lease/);
    await finish('B', await claim('B', 'again'), 'doneB');
    assert.equal((await call('status', { jobId })).usage.reportedTokens, 33);
    assert.equal((await call('plan', graph)).counts.reusable, 3);
    await db.query('UPDATE tasks SET updated_at=now() WHERE id=$1', [source]);
    assert.deepEqual((await call('plan', graph)).counts, { changed: 2, reusable: 1 });
    await db.query('DELETE FROM tasks WHERE id=$1', [output]);
    assert.equal((await call('plan', graph)).counts.changed, 3);
    member = false;
    await assert.rejects(call('start', start), /access denied/);
    await assert.rejects(call('status', { jobId }), /access denied/);
  } finally {
    if (db.isInitialized) await db.destroy();
  }
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
