const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { VerificationPolicy } = require('../dist/qa-runs/verification-policy');

const { DataSource } = require('typeorm');
const { withCluster } = require('./pg-cluster');
const { getDatabaseConfig } = require('../dist/database/database.config');
const { VerificationReviews1790902138000 } = require('../dist/migrations/1790902138000-VerificationReviews');

async function check(db) {
  const ownerId = randomUUID(), projectId = randomUUID(), id = randomUUID(), dead = randomUUID();
  const project = { id: projectId, acronym: 'EX', ownerId, active: true, approved: true };
  const task = { id, projectId, originProjectId: projectId, parentTaskId: null, producerTaskId: null,
    status: 'todo', isBug: false, archivedInCycleId: null, activity: 'idle', ownerId, relevant: true, childIds: [] };
  const snapshot = { project, candidateIds: [id, dead], snapshotAt: new Date().toISOString(),
    tasks: [task, { ...task, id: dead, relevant: false, createdAt: new Date() }],
    protection: { approved: true, projectId: randomUUID(), roots: { 1: randomUUID(), 79: randomUUID() } } };
  const before = { id, title: 'Older work', createdAt: '2019-01-01',
    testDescription: '- Check\r\n- Retest\r\n- Access\r\n- Inspect\r\n- Unclear',
    qaChecklistState: { checkedItemIds: ['item-0'], buggedItemIds: ['item-1'], buggedItemNotes: { 'item-1': ['note'] },
      improvementItemTasks: { 'item-1': [{ id: randomUUID() }] } }, evidenceIds: [randomUUID()],
    historyIds: [randomUUID()], queue: [{ id: randomUUID(), position: 3 }, { id: randomUUID(), position: 9 }] };
  const target = { workflowId: randomUUID(), revisionId: randomUUID(), stepId: 'go', persona: 'user',
    branchId: 'main', environment: 'test', build: 'one', evidence: ['after'] };
  const outcomes = ['reuse', 'draft', 'resource', 'human'].map(key => ({
    key, expected: key, forbidden: 'Wrong', manual: 'Check', features: [], rules: [], contributors: [],
    requirementRevision: '1', checks: [{ ...target, stepId: key, kind: key === 'human' ? 'design' : 'journey',
      required: true, rationale: 'Check result' }],
  }));
  const detail = { before, familyVersion: '1', queueVersion: '1', contributions: [],
    planning: { commit: 'a'.repeat(40), outcomes, candidates: [
      { ...target, stepId: 'reuse', available: true }, { ...target, stepId: 'resource', available: false }] },
    links: Object.fromEntries(outcomes.map(({ key }, i) => ['item-' + i, [key]])) };
  let reads = 0;
  const inventory = { upgradeOwner: async () => true, upgradeScope: async () => ({ snapshot, family: async key => {
    assert.equal(key, id); reads++; return detail;
  } }) };
  await db.query('CREATE TABLE projects(id uuid PRIMARY KEY, acronym text, verification_policy jsonb)');
  await db.query('INSERT INTO projects VALUES ($1,$2,NULL)', [projectId, project.acronym]);
  const migration = new VerificationReviews1790902138000();
  await migration.up(db);
  const service = new VerificationPolicy(db, { assertProjectAccess: async () => {} }, inventory);
  const preview = (input = {}, actor = ownerId) => service.previewUpgrade(projectId, actor, input);
  const original = JSON.stringify(detail);
  const result = await preview();
  assert.deepEqual(result.eligible.map(t => t.id), [id]);
  assert.equal(result.excluded[0].reason, 'not-relevant');
  assert.deepEqual(result.eligible[0].cases.map(c => c.id), ['item-0', 'item-1', 'item-2', 'item-3', 'item-4']);
  assert.deepEqual(result.eligible[0].cases.map(c => c.kind), ['existing', 'missing', 'resource', 'human', 'ambiguous']);
  await assert.rejects(preview({ apply: true }), { status: 400 });
  project.active = false;
  assert.deepEqual((await preview()).eligible, []);
  project.active = true;
  await assert.rejects(preview({}, randomUUID()), { status: 403 });
  const input = { revision: result.revision, selected: [id] };
  await assert.rejects(preview({ ...input, selected: [dead] }), { status: 409 });
  for (const [object, key, change] of [[detail, 'queueVersion', '2'], [detail, 'familyVersion', '2'],
    [detail, 'links', { 'item-0': ['changed'] }], [before, 'testDescription', '- edited'], [task, 'activity', 'job']]) {
    const prior = object[key], count = reads;
    object[key] = change;
    await assert.rejects(preview(input), { status: 409 });
    if (key === 'activity') assert.equal(reads, count);
    object[key] = prior;
  }
  assert.deepEqual(await db.query('SELECT * FROM verification_reviews'), []);
  const review = await preview(input);
  assert.ok(review.reviewId);
  const [saved] = await db.query('SELECT * FROM verification_reviews');
  assert.equal(saved.id, review.reviewId);
  assert.deepEqual(saved.selection[0].before, before);
  assert.equal(JSON.stringify(detail), original);
  await migration.down(db);
}
withCluster(async options => {
  const db = await new DataSource({ ...options, entities: getDatabaseConfig({ get: () => undefined }).entities }).initialize();
  try { await check(db); } finally { await db.destroy(); }
}).catch(error => { console.error(error); process.exitCode = 1; });
