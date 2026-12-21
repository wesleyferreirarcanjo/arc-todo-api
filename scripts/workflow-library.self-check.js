// Boots a throwaway local PostgreSQL cluster (scripts/pg-cluster.js); never point it at a shared database.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { DataSource } = require('typeorm');
const { WorkflowsService } = require('../dist/workflows/workflows.service');
const { WorkflowRevisions } = require('../dist/workflows/revisions');
const entities = require('../dist/workflows/workflow.entity');
const { buildRuns } = require('../dist/qa-runs/run-state');
const { WorkflowRevisions1790901200000 } = require('../dist/migrations/1790901200000-WorkflowRevisions');
const {
  EMPTY_SHELLS,
  WorkflowProjectLinks1790902118000,
} = require('../dist/migrations/1790902118000-WorkflowProjectLinks');
const { withCluster } = require('./pg-cluster');

const step = {
  id: 'open',
  action: 'navigate',
  target: '/checkout',
  screenId: 'cart',
  preconditions: [],
  outcome: { expected: ['Cart visible'], forbidden: ['Error page'], deadlineMs: 3000 },
  checkpoint: 'none',
  requiresAi: false,
  sideEffects: [],
};
const draft = (journey) => ({
  module: 'Shared',
  journey,
  entry: 'open',
  screens: [{ id: 'cart', version: 1, description: 'Cart' }],
  steps: [step, { ...step, id: 'done', action: 'pass' }],
  edges: [{ from: 'open', to: 'done', condition: 'Opened' }],
  personaRefs: ['guest'],
  environmentRef: 'sandbox',
  setupRef: 'seed',
  mode: 'offline',
  budgets: { maxSteps: 10, timeoutMs: 30000 },
  provenance: 'authored',
});

async function check(db) {
  const project = randomUUID(),
    other = randomUUID(),
    negative = randomUUID(),
    user = randomUUID();
  await db.query('INSERT INTO projects VALUES ($1), ($2), ($3)', [project, other, negative]);
  await db.query('INSERT INTO users (id) VALUES ($1)', [user]);
  // Legacy single-project rows, written before the link migration runs.
  async function add(p, id, draft) {
    await db.query('INSERT INTO workflows VALUES ($1,$2,1,NULL)', [id, p]);
    const revision = randomUUID();
    await db.query(
      'INSERT INTO workflow_revisions (id, project_id, workflow_id, revision, draft) VALUES ($1,$2,$3,1,$4)',
      [revision, p, id, draft],
    );
    return revision;
  }
  async function addRun(revision, by, at, active, statuses, p = project) {
    await db.query('INSERT INTO qa_runs VALUES ($1,$2,$3,$4,$5,$6)', [
      randomUUID(), p, by, active,
      { revision: { id: revision }, branches: statuses.map((s) => (typeof s === 'string' ? { status: s } : s)) },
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
  // Negative controls live in their own project so the counts above stay fixed.
  for (const [verdict, status] of [['matched', 'failed'], ['wrong-failure', 'failed'], ['unexpected-pass', 'passed'], ['inconclusive', 'uncertain']]) {
    const revision = await add(negative, randomUUID(), { journey: verdict, module: 'Controls' });
    await addRun(revision, user, 0, false, [{ status, verdict }], negative);
  }
  const shell = randomUUID(),
    granted = randomUUID();
  await db.query('INSERT INTO workflows VALUES ($1,$2,0,NULL), ($3,$2,0,NULL)', [shell, project, granted]);
  await db.query('INSERT INTO qa_environments (project_id, grants) VALUES ($1,$2)', [
    project,
    JSON.stringify([{ workflowId: granted, operations: ['navigate'] }]),
  ]);
  await new WorkflowProjectLinks1790902118000().up(db);
  const total = async (table) => (await db.query(`SELECT count(*)::int AS n FROM ${table}`))[0].n;
  // Backfill keeps every authored workflow and its project; only the unreferenced shell goes.
  assert.equal(await total('workflows'), 1284 + 6);
  assert.equal(await total('workflow_projects'), 1284 + 6);
  assert.equal(await total('workflow_revisions'), 1284 + 5);
  assert.equal((await db.query('SELECT 1 FROM workflows WHERE id=$1', [shell])).length, 0);
  assert.deepEqual(await db.query(EMPTY_SHELLS), []);

  let reads = 0;
  const query = db.query.bind(db);
  db.query = (...args) => {
    reads++;
    return query(...args);
  };
  const access = {
    assertProjectAccess: async (u) => assert.equal(u, user),
    listAccessibleProjects: async () => [],
  };
  const revisions = new WorkflowRevisions(db, access);
  const service = new WorkflowsService(db, access, revisions);
  const verdicts = await service.listWorkflows(negative, '', '', undefined, 10, user);
  assert.deepEqual(
    Object.fromEntries(verdicts.summaries.map((row) => [row.name, row.lastResult])),
    { matched: 'passed', 'wrong-failure': 'failed', 'unexpected-pass': 'failed', inconclusive: 'blocked' },
  );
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
  const record = await revisions.getRevision(project, first.draftId, 1, user);
  assert.match(JSON.stringify(record), /\{\{guest.email\}\}/);
  assert.equal(record.draft.steps[1].checkpoint, 'manual');
  await assert.rejects(revisions.resolve(project, user, [record.id]), /review/i);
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
// W is linked to A and B, V to A only, U to nothing.
async function sharing(db) {
  const [A, B, C] = [randomUUID(), randomUUID(), randomUUID()];
  const names = { [A]: 'Alpha', [B]: 'Beta', [C]: 'Gamma' };
  await db.query('INSERT INTO projects VALUES ($1),($2),($3)', [A, B, C]);
  const [wesley, admin, memberA, memberB, memberC, outsider] = Array.from({ length: 6 }, randomUUID);
  await db.query(
    'INSERT INTO users VALUES ($1,$2,true),($3,$4,true),($5,NULL,false),($6,NULL,false),($7,NULL,false),($8,NULL,false)',
    [wesley, 'WesleyFerreirArcanjo@gmail.com', admin, 'admin@example.test', memberA, memberB, memberC, outsider],
  );
  const members = { [memberA]: [A], [memberB]: [B], [memberC]: [C], [outsider]: [] };
  const projects = async () => (await db.query('SELECT id FROM projects')).map(({ id }) => id);
  const visible = async (u) => (u in members ? members[u] : await projects());
  const access = {
    async assertProjectAccess(u, p) {
      if (!(await visible(u)).includes(p)) throw Object.assign(new Error('denied'), { status: 403 });
    },
    async listAccessibleProjects(u) {
      return (await visible(u)).map((id) => ({ id, name: names[id] ?? 'Legacy', organizationId: 'org' }));
    },
  };
  const revisions = new WorkflowRevisions(db, access);
  const service = new WorkflowsService(db, access, revisions);
  const status = (code) => (e) => e.status === code;

  const W = (await service.createWorkflow(wesley, draft('Shared W'), [A, B])).workflowId;
  const V = (await revisions.saveRevision(A, randomUUID(), 0, draft('Project V'), memberA)).workflowId;
  const created = await service.createWorkflow(wesley, draft('Standalone U'));
  const U = created.workflowId;
  assert.deepEqual(created.projects, []);
  const ours = [W, V, U];
  const read = async (u) => {
    const { workflows, canManage } = await service.library(u);
    const rows = workflows.filter((w) => ours.includes(w.workflowId));
    return { canManage, ids: rows.map((w) => w.workflowId).sort(), links: Object.fromEntries(rows.map((w) => [w.workflowId, w.projects.map((p) => p.id)])) };
  };
  const a = await read(memberA);
  assert.deepEqual(a.ids, [W, V].sort());
  assert.deepEqual(a.links[W], [A]);
  assert.equal(a.canManage, false);
  const b = await read(memberB);
  assert.deepEqual(b.ids, [W]);
  assert.deepEqual(b.links[W], [B]);
  assert.deepEqual((await service.library(memberC)).workflows, []);
  assert.equal((await service.listWorkflows(C, '', '', undefined, 10, memberC)).summaries.length, 0);
  const owner = await read(wesley);
  assert.deepEqual(owner.ids, [...ours].sort());
  assert.deepEqual(owner.links[W], [A, B]);
  assert.equal(owner.canManage, true);
  assert.equal((await service.library(wesley)).workflows.filter((w) => w.workflowId === W).length, 1);
  assert.deepEqual((await service.listWorkflows(A, '', 'Shared', undefined, 10, memberA)).summaries.map((s) => s.name).sort(), ['Project V', 'Shared W']);

  // Another admin sees linked workflows (admin bypass) but never standalone ones or link controls.
  const second = await read(admin);
  assert.deepEqual(second.ids, [W, V].sort());
  assert.equal(second.canManage, false);
  await assert.rejects(service.getWorkflow(admin, U), status(404));
  await assert.rejects(revisions.getRevision(null, U, 1, admin), status(404));
  await assert.rejects(service.replaceLinks(admin, W, []), status(403));
  await assert.rejects(service.createWorkflow(admin, draft('Nope')), status(403));
  await assert.rejects(service.replaceLinks(memberA, W, [A]), status(403));
  // An ambiguous owner association fails closed.
  const twin = randomUUID();
  await db.query('INSERT INTO users VALUES ($1,$2,true)', [twin, 'wesleyferreirarcanjo@gmail.com']);
  assert.equal((await service.library(wesley)).canManage, false);
  await db.query('DELETE FROM users WHERE id=$1', [twin]);

  // Direct links without access or without a link are refused.
  await assert.rejects(revisions.getRevision(B, V, 1, memberB), status(404));
  await assert.rejects(revisions.getRevision(A, V, 1, memberB), status(403));
  await assert.rejects(revisions.getRevision(null, U, 1, outsider), status(404));
  await assert.rejects(service.getWorkflow(memberA, W), status(404));

  // Invalid replacements leave the links untouched.
  for (const bad of [[A, randomUUID()], [A, A], ['nope'], 'A'])
    await assert.rejects(service.replaceLinks(wesley, W, bad), status(400));
  assert.deepEqual((await read(wesley)).links[W], [A, B]);
  await assert.rejects(service.replaceLinks(wesley, randomUUID(), [A]), status(404));

  // Removing the last link keeps the workflow, for the owner only.
  assert.deepEqual((await service.replaceLinks(wesley, V, [])).projects, []);
  assert.deepEqual((await read(memberA)).ids, [W]);
  assert.deepEqual((await read(wesley)).links[V], []);
  assert.equal((await revisions.getRevision(null, V, 1, wesley)).draft.journey, 'Project V');
  assert.equal((await revisions.saveRevision(null, U, 1, draft('Standalone U'), wesley)).revision, 2);
  assert.equal((await service.getWorkflow(wesley, U)).revision, 2);

  // Runs need a link to the run project; a revision read through A cannot run in B.
  const [wRevision] = await revisions.resolve(B, memberB, [(await revisions.getRevision(A, W, 1, memberA)).id]);
  assert.equal(wRevision.projectId, B);
  await assert.rejects(revisions.resolve(B, memberB, [(await revisions.getRevision(null, V, 1, wesley)).id]), status(404));
  const fromA = await revisions.getRevision(A, W, 1, memberA);
  assert.throws(() => buildRuns({ userId: memberB, projectId: B, requestId: 'r' }, [fromA], { id: 'sandbox' }, {}, {}, 'f', []), /mismatch/);

  // Deleting a source project keeps the shared workflow and its other links.
  await db.query('DELETE FROM projects WHERE id=$1', [A]);
  assert.deepEqual((await read(wesley)).links[W], [B]);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM workflow_revisions WHERE workflow_id=$1', [W]))[0].n, 1);
  assert.deepEqual((await read(memberB)).ids, [W]);
}

withCluster(async (options) => {
  const db = await new DataSource({
    ...options,
    entities: [entities.Workflow, entities.WorkflowProject, entities.WorkflowRevision, entities.WorkflowScreenVersion],
  }).initialize();
  try {
    await db.query(`CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
      CREATE TABLE projects (id uuid PRIMARY KEY);
      CREATE TABLE users (id uuid PRIMARY KEY, sso_assign text, is_admin boolean NOT NULL DEFAULT false);
      CREATE TABLE qa_runs (id uuid, project_id uuid, user_id uuid, active boolean, state jsonb, created_at timestamptz);
      CREATE TABLE qa_environments (id uuid DEFAULT uuid_generate_v4(), project_id uuid, origins jsonb DEFAULT '[]', grants jsonb DEFAULT '[]');`);
    await new WorkflowRevisions1790901200000().up(db);
    await check(db);
    await sharing(db);
  } finally {
    await db.destroy();
  }
}).catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
