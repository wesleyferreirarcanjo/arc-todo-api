// Boots a throwaway local PostgreSQL cluster (scripts/pg-cluster.js); never point it at a shared database.
const assert = require('node:assert/strict');
const { DataSource } = require('typeorm');
const { QaWorkflowGrants1790902120000 } = require('../dist/migrations/1790902120000-QaWorkflowGrants');
const { withCluster } = require('./pg-cluster');

const id = 'b7bc4c9e-5499-4078-bb9f-bdc381a00f11';
const origin = 'https://ifo33mi1s8efs8myb5g441vh.201.23.65.113.sslip.io';
const other = { accountId: 'member', workflowId: 'kept', origin, operations: ['navigate'] };
// Already granted, and wider than the migration asks for.
const wide = { accountId: 'member', workflowId: '27e2e28a-ba54-4c31-b09b-6e48035b7128', origin, operations: ['navigate', 'submit'] };
// Narrower than the migration asks for, so the full grant is added beside it.
const narrow = { accountId: 'member', workflowId: '5e3afea2-0cd7-4195-be1c-02d759293e00', origin, operations: ['navigate'] };

withCluster(async (options) => {
  const db = await new DataSource(options).initialize();
  try {
    await db.query('CREATE TABLE qa_environments (id uuid PRIMARY KEY, origins text[] NOT NULL, grants jsonb NOT NULL)');
    const elsewhere = '00000000-0000-4000-8000-000000000001';
    for (const row of [id, elsewhere])
      await db.query('INSERT INTO qa_environments VALUES ($1,$2,$3)', [row, [origin], JSON.stringify([other, narrow, wide])]);
    const read = async (row) => (await db.query('SELECT grants FROM qa_environments WHERE id=$1', [row]))[0].grants;
    const migration = new QaWorkflowGrants1790902120000();
    await migration.up(db);
    const added = await read(id);
    assert.equal(added.length, 25);
    assert.deepEqual(added.slice(0, 3), [other, narrow, wide]);
    assert.equal(new Set(added.map((g) => g.workflowId)).size, 24);
    assert(added.every((g) => g.origin === origin && g.operations.every((o) => ['navigate', 'submit'].includes(o))));
    await migration.up(db);
    assert.deepEqual(await read(id), added);
    assert.deepEqual(await read(elsewhere), [other, narrow, wide]);
    await migration.down(db);
    assert.deepEqual(await read(id), [other, narrow, wide]);
  } finally {
    await db.destroy();
  }
}).catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
