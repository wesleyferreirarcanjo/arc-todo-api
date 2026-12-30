const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { DataSource } = require('typeorm');
const { withCluster } = require('./pg-cluster');
const { getDatabaseConfig } = require('../dist/database/database.config');
const { VerificationPolicy } = require('../dist/qa-runs/verification-policy');
const pilot = require('../docs/verification-pilot.json');

async function check(db) {
  const [projectId, control, ownerId, first, second, skipped, child] = Array.from({ length: 7 }, () => randomUUID());
  const grant = { projectId, isolated: true, pilot, previousStable: true, classicVerified: true,
    recoveryReceipt: randomUUID(), rollbackVerified: true, unresolved: 0, errorLimit: 0,
    pins: { skill: 'ff0850561ca9fd852e5160a7751cc8af40f89722', extension: pilot.revisions.extension,
      mcp: '679306aec8651d79c00fa8d662ca3ccdd814c0e0' } };
  const project = { id: projectId, ownerId, acronym: 'LAB', active: true, approved: true };
  const tasks = [first, second, skipped, child].map(id => ({ id, projectId, ownerId, originProjectId: projectId,
    status: 'todo', relevant: id !== skipped, activity: 'idle', producerTaskId: null, archivedInCycleId: null,
    isBug: false, childIds: id === first ? [child] : [], parentTaskId: id === child ? first : null }));
  const snapshot = { project, tasks, candidateIds: [first, second, skipped], snapshotAt: new Date().toISOString(),
    protection: { approved: true, projectId: randomUUID(), roots: { 1: randomUUID(), 79: randomUUID() } } };
  await db.query('CREATE TABLE projects(id uuid PRIMARY KEY, acronym text, verification_policy jsonb)');
  await db.query("INSERT INTO projects VALUES ($1,'LAB',NULL),($2,'CTL',NULL)", [projectId, control]);
  await db.query('CREATE TABLE tasks(id uuid PRIMARY KEY, project_id uuid, state jsonb)');
  for (const task of [...tasks, { id: randomUUID(), projectId: control, status: 'dev_test' }]) {
    await db.query('INSERT INTO tasks VALUES ($1,$2,$3)', [task.id, task.projectId, { ...task, title: task.id,
      testDescription: '- Check receipt', qaChecklistState: { checkedItemIds: ['item-0'] }, queue: [],
      evidenceIds: [randomUUID()], historyIds: [randomUUID()] }]);
  }
  for (const suffix of ['136000-VerificationJournal','137000-VerificationPlans','138000-VerificationReviews',
    '140000-VerificationRouting','141000-VerificationEnrollment']) {
    const [Migration] = Object.values(require('../dist/migrations/1790902' + suffix));
    await new Migration().up(db);
  }
  const inventory = {
    rehearsal: grant, upgradeOwner: async (_, p, u) => p === projectId && u === ownerId,
    upgradeScope: async (tx, p) => {
      assert.equal(p, projectId);
      return { snapshot, family: async id => {
        assert.ok([first, second].includes(id));
        const [row] = await tx.query('SELECT state, xmin::text AS version FROM tasks WHERE project_id=$1 AND id=$2 FOR UPDATE', [p,id]);
        return { before: row.state, familyVersion: row.version, queueVersion: '1',
          contributions: id === first ? [{ id: child, implementation: 'receipt' }] : [],
          planning: { commit: pilot.revisions.api, candidates: [], outcomes: [{ key: 'total', expected: 'Total',
            forbidden: 'Empty', manual: 'Read receipt', checks: [], features: [], rules: [], contributors: [], requirementRevision: '1' }] },
          links: { 'item-0': ['total'] } };
      } };
    },
  };
  const service = new VerificationPolicy(db, { assertProjectAccess: async () => {} }, inventory);
  const preview = body => service.previewUpgrade(projectId, ownerId, body);
  const { revision } = await preview({});
  const { reviewId } = await preview({ revision, selected: [first, second] });
  const apply = (extra = {}, p = projectId, u = ownerId) => service.applySelection(p, u, {
    previewId: reviewId, expectedEpoch: 0, ...extra });
  const rows = table => db.query('SELECT * FROM ' + table + ' ORDER BY 1');
  const original = await rows('tasks'), boards = await rows('projects');
  assert.deepEqual((await apply()).cards.map(c => c.id).sort(), [first, second].sort());
  assert.deepEqual(await rows('verification_plans'), []);
  const confirm = { confirm: true };
  await assert.rejects(apply(confirm, control), { status: 403 });
  await assert.rejects(apply(confirm, projectId, randomUUID()), { status: 403 });
  await assert.rejects(apply({ ...confirm, expectedEpoch: 1 }), { status: 409 });
  for (const [obj,key,value] of [[grant,'previousStable',false],[grant,'rollbackVerified',false],
    [grant,'classicVerified',false],[grant,'unresolved',1],[grant,'isolated',false],[grant.pins,'skill','old'],
    [pilot.matrix[0],'falsePasses',1],[pilot.checks[0],'exit',1]]) {
    const old = obj[key]; obj[key] = value;
    await assert.rejects(apply(confirm)); obj[key] = old;
  }
  for (const [obj,key,value] of [[tasks[3],'activity','agent'],[tasks[3],'producerTaskId',randomUUID()],
    [tasks[3],'parentTaskId',null],[tasks[0],'ownerId',null],[project,'active',false]]) {
    const old = obj[key]; obj[key] = value;
    assert.ok((await apply(confirm)).conflicts.length); obj[key] = old;
  }
  assert.deepEqual(await rows('verification_plans'), []);
  await db.query("ALTER TABLE verification_journal ADD CONSTRAINT interrupt CHECK (action <> 'enroll')");
  await assert.rejects(apply(confirm), /interrupt/);
  assert.deepEqual(await rows('verification_plans'), []);
  await db.query('ALTER TABLE verification_journal DROP CONSTRAINT interrupt');
  const receipt = await apply(confirm);
  assert.deepEqual(await apply(confirm), receipt);
  assert.deepEqual(receipt.excluded, [{ id: skipped, reason: 'not-relevant' }]);
  assert.deepEqual((await rows('verification_plans')).map(p => p.task_id).sort(), [first, second].sort());
  assert.deepEqual(await rows('tasks'), original);
  assert.deepEqual(await rows('projects'), boards);
  const undo = id => apply({ ...confirm, undo: receipt.cards.find(c => c.id === id).enrollmentId });
  tasks[3].ownerId = randomUUID();
  assert.deepEqual((await undo(first)).conflicts, [first]);
  tasks[3].ownerId = ownerId;
  assert.equal((await rows('verification_plans')).length, 2);
  assert.equal((await undo(first)).cards.find(c => c.id === first).state, 'removed');
  assert.deepEqual(await undo(first), await apply(confirm));
  assert.deepEqual((await rows('verification_plans')).map(p => p.task_id), [second]);
  await undo(second);
  assert.deepEqual(await rows('verification_plans'), []);
  assert.deepEqual(await rows('tasks'), original);
  const next = await preview({ revision, selected: [first] });
  await db.query("UPDATE tasks SET state=state || '{\"title\":\"edited\"}' WHERE id=$1", [first]);
  assert.ok((await apply({ ...confirm, previewId: next.reviewId })).conflicts.length);
  assert.deepEqual(await rows('verification_plans'), []);
}
withCluster(async options => {
  const db = await new DataSource({ ...options, entities: getDatabaseConfig({ get: () => undefined }).entities }).initialize();
  try { await check(db); } finally { await db.destroy(); }
}).catch(error => { console.error(error); process.exitCode = 1; });
