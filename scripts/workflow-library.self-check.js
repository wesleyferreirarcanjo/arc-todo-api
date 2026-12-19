const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { randomUUID } = require('node:crypto');
const { ConflictException } = require('@nestjs/common');
const { WorkflowsService } = require('../dist/workflows/workflows.service');
const {
  validateDraft,
  WorkflowRevisions,
} = require('../dist/workflows/revisions');

async function check() {
  const sql = new DatabaseSync(':memory:');
  sql.exec(`CREATE TABLE workflows (id TEXT PRIMARY KEY, project_id TEXT, latest_revision INTEGER, published_revision INTEGER);
    CREATE TABLE workflow_revisions (id TEXT, project_id TEXT, workflow_id TEXT, revision INTEGER, draft TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);`);
  const project = randomUUID(),
    other = randomUUID(),
    user = randomUUID();
  function add(p, id, draft) {
    sql.prepare('INSERT INTO workflows VALUES (?,?,1,NULL)').run(id, p);
    sql
      .prepare(
        'INSERT INTO workflow_revisions (id, project_id, workflow_id, revision, draft) VALUES (?,?,?,1,?)',
      )
      .run(randomUUID(), p, id, JSON.stringify(draft));
  }
  const ids = new Set();
  for (let i = 0; i < 1284; i++) {
    const id = randomUUID();
    ids.add(id);
    add(project, id, {
      journey: 'Guest checkout ' + (i % 12),
      module: i % 2 ? 'Cart' : 'Orders',
    });
  }
  add(other, randomUUID(), { journey: 'Guest checkout 0', module: 'Cart' });
  let reads = 0;
  const db = {
    query: async (query, args) => {
      reads++;
      if (query.includes('FROM qa_runs')) {
        assert.deepEqual(args.slice(0, 2), [project, user]);
        return args[2].length
          ? [
              {
                revisionId: args[2][0],
                id: 'run',
                active: false,
                statuses: ['passed', 'failed'],
              },
            ]
          : [];
      }
      return sql
        .prepare(query)
        .all(Object.fromEntries(args.map((v, i) => ['$' + (i + 1), v])));
    },
  };
  const access = { assertProjectAccess: async (u) => assert.equal(u, user) };
  const saved = new Map();
  const revisions = {
    async saveRevision(p, id, base, draft) {
      validateDraft(draft);
      if (saved.has(id)) throw new ConflictException();
      saved.set(id, { draft });
      add(p, id, draft);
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
    assert.equal(page.summaries[0].lastRunId, 'run');
    assert.equal(page.summaries[0].lastResult, 'failed');
    for (const row of page.summaries) {
      assert(ids.delete(row.workflowId));
      assert(!('draft' in row));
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
    'draft',
  );
  const next = await service.listWorkflows(
    project,
    '',
    '',
    latest.nextCursor,
    4,
    user,
    'recent',
    'draft',
  );
  assert.equal(
    new Set(
      [...latest.summaries, ...next.summaries].map((row) => row.workflowId),
    ).size,
    8,
  );
  assert.equal(
    (
      await service.listWorkflows(
        project,
        '',
        '',
        undefined,
        4,
        user,
        'recent',
        'published',
      )
    ).summaries.length,
    0,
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
  sql.close();
}
check().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
