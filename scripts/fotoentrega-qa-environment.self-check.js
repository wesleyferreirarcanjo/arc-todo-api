// Boots a throwaway local PostgreSQL cluster (scripts/pg-cluster.js); never point it at a shared database.
const assert = require('node:assert/strict');
const { DataSource } = require('typeorm');
const { QaEnvironments1790901870000 } = require('../dist/migrations/1790901870000-QaEnvironments');
const { FotoEntregaQaEnvironment1790902122000 } = require('../dist/migrations/1790902122000-FotoEntregaQaEnvironment');
const { QaEvidence1790902113000 } = require('../dist/migrations/1790902113000-QaEvidence');
const { FotoEntregaQaPictures1790902123000 } = require('../dist/migrations/1790902123000-FotoEntregaQaPictures');
const { withCluster } = require('./pg-cluster');

const project = 'd08c1b0e-abe2-44c2-bf4c-0f5076a49a57';

withCluster(async (options) => {
  const db = await new DataSource(options).initialize();
  try {
    await db.query('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"');
    await db.query('CREATE TABLE projects (id uuid PRIMARY KEY)');
    await new QaEnvironments1790901870000().up(db);
    const rows = () => db.query('SELECT * FROM qa_environments ORDER BY origins');
    const migration = new FotoEntregaQaEnvironment1790902122000();
    await migration.up(db);
    assert.equal((await rows()).length, 0);
    await db.query('INSERT INTO projects VALUES ($1)', [project]);
    await db.query("INSERT INTO qa_environments (project_id, origins, deployed_build) VALUES ($1, ARRAY['https://kept.test'], 'kept')", [project]);
    const [kept] = await rows();
    await migration.up(db);
    await migration.up(db);
    const [added, ...rest] = await rows();
    assert.deepEqual(rest, [kept]);
    assert.equal(added.kind, 'test');
    assert.equal(added.project_id, project);
    assert.equal(added.origins.length, 1);
    assert.equal(added.grants.length, 19);
    assert.equal(new Set(added.grants.map((g) => g.workflowId)).size, 19);
    assert(added.grants.every((g) => g.origin === added.origins[0] && ['guest', 'member'].includes(g.accountId) &&
      g.operations.every((o) => ['navigate', 'submit'].includes(o))));
    await db.query('CREATE TABLE qa_run_artifacts (ref uuid PRIMARY KEY)');
    await new QaEvidence1790902113000().up(db);
    const pictures = new FotoEntregaQaPictures1790902123000();
    await db.query(`UPDATE qa_environments SET grants = grants || '[{"workflowId":"other"}]' WHERE id=$1`, [added.id]);
    await pictures.up(db);
    await pictures.up(db);
    const [listed] = await db.query('SELECT grants FROM qa_environments WHERE id=$1', [added.id]);
    assert.deepEqual(listed.grants.at(-1), { workflowId: 'other' });
    assert.deepEqual(listed.grants.slice(0, -1).map(({ reviewedPages, ...g }) => g), added.grants);
    for (const { reviewedPages } of listed.grants.slice(0, -1))
      assert(reviewedPages.length && reviewedPages.every((p) => /^\/[a-z/-]*$/.test(p.path) && p.path !== '/app/ftp-lab' && !p.mask.length));
    const policy = () => db.query('SELECT mode, max_bytes FROM qa_evidence_policy');
    assert.deepEqual(await policy(), [{ mode: 'all', max_bytes: '262144000' }]);
    await db.query('UPDATE qa_evidence_policy SET max_bytes=5');
    await pictures.up(db);
    assert.equal((await policy())[0].max_bytes, '5');
    await pictures.down(db);
    assert((await db.query('SELECT grants FROM qa_environments WHERE id=$1', [added.id]))[0].grants.every((g) => !g.reviewedPages));
    await migration.down(db);
    assert.deepEqual(await rows(), [kept]);
  } finally {
    await db.destroy();
  }
}).catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
