// Run against a disposable local PostgreSQL database with PGPORT set (PGPASSWORD etc. as needed).
const assert = require('node:assert/strict');
const { Client } = require('pg');
const { randomUUID } = require('node:crypto');
const { ConflictException } = require('@nestjs/common');
const { WorkflowsService } = require('../dist/workflows/workflows.service');
const {
  validateDraft,
  WorkflowRevisions,
} = require('../dist/workflows/revisions');

async function check(sql) {
  await sql.query(`CREATE TABLE workflows (id TEXT PRIMARY KEY, project_id TEXT, latest_revision INTEGER, published_revision INTEGER);
    CREATE TABLE workflow_revisions (id TEXT, project_id TEXT, workflow_id TEXT, revision INTEGER, draft JSONB, created_at TIMESTAMPTZ DEFAULT clock_timestamp());
    CREATE TABLE qa_runs (id TEXT, project_id TEXT, user_id TEXT, active BOOLEAN, state JSONB, created_at TIMESTAMPTZ);`);
  const project = randomUUID(),
    other = randomUUID(),
    user = randomUUID();
  async function add(p, id, draft) {
    await sql.query('INSERT INTO workflows VALUES ($1,$2,1,NULL)', [id, p]);
    const revision = randomUUID();
    await sql.query(
      'INSERT INTO workflow_revisions (id, project_id, workflow_id, revision, draft) VALUES ($1,$2,$3,1,$4)',
      [revision, p, id, draft],
    );
    return revision;
  }
  async function addRun(revision, by, at, active, statuses) {
    await sql.query('INSERT INTO qa_runs VALUES ($1,$2,$3,$4,$5,$6)', [
      randomUUID(), project, by, active,
      { revision: { id: revision }, branches: statuses.map((status) => ({ status })) },
      new Date(Date.UTC(2026, 0, 1, 0, at)),
    ]);
  }
  const ids = new Set();
  const failed = new Set();
  for (let i = 0; i < 1284; i++) {
    const id = randomUUID();
    ids.add(id);
    const revision = await add(project, id, {
      journey: 'Guest checkout ' + (i % 12),
      module: i % 2 ? 'Cart' : 'Orders',
    });
    // Every 10th workflow: an older pass, then a newer partly failed run. Others' runs never count.
    if (i % 10 === 0) {
      failed.add(id);
      await addRun(revision, user, 0, false, ['passed']);
      await addRun(revision, user, 1, false, ['passed', 'failed']);
    } else if (i % 10 === 1) await addRun(revision, randomUUID(), 0, false, ['passed']);
  }
  await add(other, randomUUID(), { journey: 'Guest checkout 0', module: 'Cart' });
  let reads = 0;
  const db = {
    query: async (query, args) => {
      reads++;
      return (await sql.query(query, args)).rows;
    },
  };
  const access = { assertProjectAccess: async (u) => assert.equal(u, user) };
  const saved = new Map();
  const revisions = {
    async saveRevision(p, id, base, draft) {
      validateDraft(draft);
      if (saved.has(id)) throw new ConflictException();
      saved.set(id, { draft });
      await add(p, id, draft);
    },
    async getRevision(p, id) {
      return saved.get(id);
    },
  };
  const service = new WorkflowsService(db, access, revisions);
  let cursor;
  do {
    const page = await service.listWorkflows(
      project,
      'guest',
      '',
      cursor,
      37,
      user,
    );
    assert.deepEqual(
      page.moduleCounts.map((m) => m.count),
      [642, 642],
    );
    for (const row of page.summaries) {
      assert(ids.delete(row.workflowId));
      assert(!('draft' in row));
      const ran = failed.has(row.workflowId);
      assert.equal(row.lastResult, ran ? 'failed' : null);
      assert.equal(!!row.lastRunId, ran);
    }
    cursor = page.nextCursor;
    if (cursor) {
      const before = reads;
      await assert.rejects(
        service.listWorkflows(other, 'guest', '', cursor, 37, user),
        /cursor/i,
      );
      assert.equal(reads, before);
    }
  } while (cursor);
  assert.equal(ids.size, 0);
  const latest = await service.listWorkflows(
    project,
    '',
    '',
    undefined,
    4,
    user,
    'recent',
    'failed',
  );
  const next = await service.listWorkflows(
    project,
    '',
    '',
    latest.nextCursor,
    4,
    user,
    'recent',
    'failed',
  );
  const pages = [...latest.summaries, ...next.summaries];
  assert.equal(new Set(pages.map((row) => row.workflowId)).size, 8);
  assert(pages.every((row) => failed.has(row.workflowId)));
  const counted = async (result) =>
    (await service.listWorkflows(project, '', '', undefined, 4, user, 'recent', result))
      .moduleCounts.reduce((sum, m) => sum + m.count, 0);
  assert.equal(await counted('failed'), failed.size);
  assert.equal(await counted('none'), 1284 - failed.size);
  assert.equal(await counted('passed'), 0);
  await assert.rejects(
    service.listWorkflows(project, '', '', undefined, 4, user, 'recent', 'draft'),
    /filters/,
  );
  const recording = {
    id: 'wf-42',
    name: 'Forma Guest checkout',
    origin: 'https://forma.example',
    revision: 1,
    steps: [
      {
        id: 'step-1',
        action: 'input',
        route: '/order',
        role: 'textbox',
        name: 'Email',
        locator: { testId: 'email' },
        value: '{{guest.email}}',
      },
      {
        id: 'step-2',
        action: 'manual',
        route: '/order',
        manual: true,
        name: 'Password',
        role: 'textbox',
        locator: {},
      },
    ],
  };
  const original = structuredClone(recording);
  const run = () =>
    service.importRecording(project, 'wf-42', 1, recording, user);
  const first = await run();
  assert.deepEqual(await run(), first);
  assert.deepEqual(recording, original);
  assert.equal(saved.size, 1);
  const record = saved.get(first.draftId);
  assert.match(JSON.stringify(record), /\{\{guest.email\}\}/);
  assert.equal(record.draft.steps[1].checkpoint, 'manual');
  const resolver = new WorkflowRevisions(
    { getRepository: () => ({ findBy: async () => [record] }) },
    access,
  );
  await assert.rejects(
    resolver.resolve(project, user, [randomUUID()]),
    /review/i,
  );
  assert.equal(
    (await service.listWorkflows(project, 'Forma', '', null, 10, user))
      .summaries.length,
    1,
  );
  const bad = structuredClone(recording);
  bad.steps[0].value = 'unsafe literal';
  await assert.rejects(
    service.importRecording(project, 'wf-42', 1, bad, user),
    /unsanitized/,
  );
  const selected = await service.listWorkflows(
    project,
    'guest',
    'Cart',
    null,
    50,
    user,
  );
  assert.equal(selected.summaries.length, 50);
  assert(selected.summaries.every((row) => row.module === 'Cart'));
}
(async () => {
  assert(process.env.PGPORT);
  const sql = new Client({ host: process.env.PGHOST || '127.0.0.1', user: process.env.PGUSER || 'postgres', database: process.env.PGDATABASE || 'postgres' });
  await sql.connect();
  const schema = 'library_test_' + process.pid;
  await sql.query('CREATE SCHEMA ' + schema + '; SET search_path TO ' + schema);
  try {
    await check(sql);
  } finally {
    await sql.query('DROP SCHEMA ' + schema + ' CASCADE');
    await sql.end();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
