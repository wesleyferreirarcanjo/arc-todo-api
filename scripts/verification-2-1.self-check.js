const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { DataSource } = require('typeorm');
const {
  WorkflowRevisions,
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
const { WorkflowsService } = require('../dist/workflows/workflows.service');
const { LIBRARY_OWNER_SSO } = require('../dist/workflows/revisions');
const { mkdtempSync, writeFileSync, rmSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const { tmpdir } = require('node:os');

async function check(db) {
  const project = randomUUID(), user = randomUUID(), other = randomUUID();
  await db.query('INSERT INTO projects VALUES ($1)', [project]);
  await db.query('INSERT INTO users VALUES ($1,$2,true)', [user, LIBRARY_OWNER_SSO]);
  const access = { async assertProjectAccess(u, p) { assert.equal(p, project); } };
  const root = mkdtempSync(join(tmpdir(), 'journey-'));
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
  try {
    git('init', '-q');
    const reviewed = new Set();
    const source = { async approved(p) {
      assert.equal(p, project);
      return { projectId: project, repository: 'fixture', root, reviewed, dependencies: ['web'] };
    } };
    const revisions = new WorkflowRevisions(db, access, source);
    const service = new WorkflowsService(db, access, revisions);
    const journey = { draft, scenarios: ['small'], profiles: ['single'], guide: ['Check receipt'] };
    const manifest = { version: 1, projectId: project, journeys: { checkout: journey },
      personas: { guest: 'Guest' }, recipes: { seed: 'Create cart' },
      scenarios: { small: 'One item' }, profiles: { single: 1 }, references: {} };
    function commit() {
      writeFileSync(join(root, 'tests.json'), JSON.stringify(manifest));
      git('add', 'tests.json');
      git('-c', 'user.name=Fixture', '-c', 'user.email=qa@example.test', 'commit', '-qm', 'fixture');
      const sha = git('rev-parse', 'HEAD');
      reviewed.add(sha);
      return sha;
    }
    const first = commit();
    const load = (sha, actor = user) => service.importTest(project, sha, 'checkout', actor);
    const resolve = sha => service.resolveTest(project, sha, 'checkout', user);
    assert.deepEqual(await service.discoverTests(project, first, user), [{ journeyId: 'checkout', intent: draft.journey }]);
    await assert.rejects(load(first, other), /owner/);
    await assert.rejects(resolve(first), /not imported/);
    const [a, b] = await Promise.all([load(first), load(first)]);
    assert.equal(a.revision.id, b.revision.id);
    assert.equal((await resolve(first)).revision.id, a.revision.id);
    await assert.rejects(resolve('HEAD'), /commit/);
    reviewed.add('0'.repeat(40));
    await assert.rejects(resolve('0'.repeat(40)), /missing/i);
    assert.equal((await revisions.resolve(project, user, [a.revision.id]))[0].id, a.revision.id);
    reviewed.delete(first);
    await assert.rejects(revisions.resolve(project, user, [a.revision.id]), /reviewed/);
    await assert.rejects(resolve(first), /reviewed/);
    reviewed.add(first);
    draft.journey = 'New checkout';
    const second = commit();
    const c = await load(second);
    assert.equal(c.revision.revision, 2);
    assert.equal(c.revision.workflowId, a.revision.workflowId);
    assert.equal((await load(first)).revision.id, a.revision.id);
    assert.equal((await resolve(first)).revision.draft.journey, 'Guest checkout');
    assert.deepEqual(await revisions.resolve(project, user, 'all'), []);
    await assert.rejects(revisions.saveRevision(project, a.revision.workflowId, 2, draft, user), /Git/);
    journey.scenarios = ['missing'];
    await assert.rejects(load(commit()), /scenario/i);
    const local = await revisions.saveRevision(project, randomUUID(), 0, draft, user);
    await db.manager.update(Workflow, local.workflowId, { publishedRevision: 1 });
    const preview = await service.previewTest(project, local.workflowId, 1, user);
    assert.equal(preview.draft.journey, draft.journey);
    assert.deepEqual(await revisions.resolve(project, user, 'all'), [local]);
    assert.equal(await db.manager.count(WorkflowRevision), 3);
    // Simulate inconsistent Arc history without changing the immutable Git object.
    await db.query("UPDATE workflow_revisions SET draft=jsonb_set(draft,'{journey}',to_jsonb('Mismatch'::text)) WHERE id=$1", [a.revision.id]);
    await assert.rejects(load(first), /Inconsistent/);
    await db.query("UPDATE workflow_revisions SET draft=jsonb_set(draft,'{provenance}',to_jsonb('local'::text)) WHERE id=$1", [a.revision.id]);
    await assert.rejects(load(first), /Local workflow draft/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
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
