const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { DataSource } = require('typeorm');
const {
  WorkflowRevisions,
  validateDraft,
} = require('../dist/workflows/revisions');
const {
  Workflow,
  WorkflowProject,
  WorkflowRevision,
  WorkflowScreenVersion,
} = require('../dist/workflows/workflow.entity');
const {
  WorkflowRevisions1790901200000,
} = require('../dist/migrations/1790901200000-WorkflowRevisions');
const {
  WorkflowProjectLinks1790902118000,
} = require('../dist/migrations/1790902118000-WorkflowProjectLinks');
const { withCluster } = require('./pg-cluster');

const step = {
  id: 'checkout',
  action: 'click',
  target: 'Place order',
  screenId: 'cart',
  preconditions: ['Cart has items'],
  outcome: {
    expected: ['Receipt visible'],
    forbidden: ['Duplicate order'],
    deadlineMs: 3000,
  },
  checkpoint: 'automatic',
  requiresAi: false,
  includeInClef: true,
  onTargetChange: 'manual',
  sideEffects: ['order'],
};
const draft = {
  module: 'Forma',
  journey: 'Guest checkout',
  entry: 'checkout',
  screens: [{ id: 'cart', version: 1, description: 'Order summary' }],
  steps: [step, { ...step, id: 'receipt', action: 'pass' }],
  edges: [{ from: 'checkout', to: 'receipt', condition: 'Order accepted' }],
  personaRefs: ['guest'],
  environmentRef: 'sandbox',
  setupRef: 'seed',
  mode: 'offline',
  budgets: { maxSteps: 10, timeoutMs: 30000 },
  provenance: 'recorded',
};
validateDraft(draft);
const pin = { stepId: 'checkout', errorCode: 'api-check', observedValue: '500' };
validateDraft({ ...draft, expectedFailure: pin });
for (const change of [
  (d) => (d.expectedFailure = { ...pin, stepId: 'unknown' }),
  (d) => (d.expectedFailure = { ...pin, observedValue: '500 extra' }),
  (d) => (d.expectedFailure = { ...pin, errorCode: 'text', observedValue: 'token=unsafe' }),
  (d) => (d.expectedFailure = { ...pin, errorCode: 'missing' }),
  (d) => (d.steps[0].includeInClef = 'true'),
  (d) => (d.steps[0].onTargetChange = 'skip'),
  (d) => (d.edges[0].to = 'unknown'),
  (d) => (d.edges = []),
  (d) => d.edges.push({ ...d.edges[0], to: 'checkout' }),
  (d) => (d.steps[0].outcome.expected = []),
  (d) => (d.steps[0].outcome.forbidden = []),
  (d) => delete d.steps[0].requiresAi,
  (d) => (d.steps[0].password = 'plaintext'),
  (d) => (d.steps[0].target = 'password=hunter2'),
  (d) => (d.steps[1].id = 'checkout'),
]) {
  const invalid = structuredClone(draft);
  change(invalid);
  assert.throws(
    () => validateDraft(invalid),
    (e) => e.status === 400,
  );
}
validateDraft({
  ...draft,
  edges: [
    ...draft.edges,
    { from: 'checkout', to: 'checkout', condition: 'Retry', maxVisits: 2 },
  ],
});

async function check(db) {
  const project = randomUUID(),
    unlinked = randomUUID(),
    workflow = randomUUID(),
    user = randomUUID();
  await db.query('INSERT INTO projects VALUES ($1), ($2)', [project, unlinked]);
  await db.query('INSERT INTO users VALUES ($1)', [user]);
  const access = {
    async assertProjectAccess(u, p) {
      assert.equal(u, user);
      if (p !== project && p !== unlinked) throw Error('foreign');
    },
  };
  const service = new WorkflowRevisions(db, access);
  const save = (base, d = draft, p = project) =>
    service.saveRevision(p, workflow, base, d, user);
  let fourth;
  for (let i = 0; i < 4; i++) fourth = await save(i);
  await db.manager.update(Workflow, { id: workflow }, { publishedRevision: 4 });
  const results = await Promise.allSettled([save(4), save(4)]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(results.find((r) => r.status === 'rejected').reason.status, 409);
  assert.deepEqual(
    await service.getRevision(project, workflow, 4, user),
    fourth,
  );
  assert.deepEqual(await service.resolve(project, user, 'all'), [fourth]);
  assert.deepEqual(await service.resolve(project, user, [fourth.id]), [fourth]);
  await assert.rejects(
    service.getRevision(randomUUID(), workflow, 4, user),
    /foreign/,
  );
  await assert.rejects(save(5, draft, randomUUID()), /foreign/);
  // A project that can be opened but is not linked never reaches the workflow.
  await assert.rejects(service.getRevision(unlinked, workflow, 4, user), (e) => e.status === 404);
  await assert.rejects(save(5, draft, unlinked), (e) => e.status === 404);
  await assert.rejects(service.resolve(unlinked, user, [fourth.id]), (e) => e.status === 404);
  assert.deepEqual(await service.resolve(unlinked, user, 'all'), []);
  // Standalone paths belong to the owner account only.
  await assert.rejects(service.getRevision(null, workflow, 4, user), (e) => e.status === 404);
  await assert.rejects(service.saveRevision(null, randomUUID(), 0, draft, user), (e) => e.status === 404);
  await assert.rejects(
    save(5, {
      ...draft,
      screens: [{ ...draft.screens[0], description: 'changed' }],
    }),
    (e) => e.status === 409,
  );
}

// Run migrations and concurrent writers against an isolated local cluster.
withCluster(async (options) => {
  const db = await new DataSource({
    ...options,
    entities: [Workflow, WorkflowProject, WorkflowRevision, WorkflowScreenVersion],
  }).initialize();
  try {
    await db.query(
      'CREATE EXTENSION IF NOT EXISTS "uuid-ossp"; CREATE TABLE projects(id uuid PRIMARY KEY); CREATE TABLE users(id uuid PRIMARY KEY, sso_assign text, is_admin boolean DEFAULT false); CREATE TABLE qa_runs(state jsonb); CREATE TABLE qa_environments(grants jsonb)',
    );
    const migrations = [new WorkflowRevisions1790901200000(), new WorkflowProjectLinks1790902118000()];
    for (const m of migrations) await m.up(db);
    await check(db);
    for (const m of migrations.reverse()) await m.down(db);
  } finally {
    await db.destroy();
  }
}).catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
