const assert = require('node:assert/strict');
const { randomUUID: uuid } = require('node:crypto');
const { DataSource } = require('typeorm');
const { withCluster } = require('./pg-cluster');
const { ReviewInbox } = require('../dist/qa-runs/review-inbox');
const { QaEnvironment } = require('../dist/qa-runs/environment.entity');
const { buildVerificationPlan } = require('../dist/tasks/verification-plan');
const { ReviewInbox1790902142000 } = require('../dist/migrations/1790902142000-ReviewInbox');
const { QaRunsModule } = require('../dist/qa-runs/qa-runs.module');
const { ReviewInboxController } = require('../dist/qa-runs/qa-runs.controller');

assert.equal(Reflect.getMetadata('controllers', QaRunsModule).includes(ReviewInboxController),
  process.env.ARC_QA_VERIFICATION === 'on');

async function check(db, exercise) {
  const userId = uuid();
  await db.query('INSERT INTO users VALUES ($1)', [userId]);
  const records = [await fixture(db, userId, 'alpha'), ...(exercise ? [] : [await fixture(db, userId, 'beta')])];
  const scope = records.map(({ projectId, taskId }) => ({ projectId, taskId }));
  const inventory = { reviewScope: async () => [...scope, scope[0]],
    read: async (_, projectId, actor, taskId) => {
      assert.equal(actor, userId);
      const row = records.find(r => r.projectId === projectId && r.taskId === taskId);
      assert(!row.revoked);
      return row;
    } };
  const list = (offset, limit) => new ReviewInbox(db, inventory).list(userId, offset, limit);
  const act = (page, item, action, position) => new ReviewInbox(db, inventory).change(userId,
    { expectedVersion: page.version, ...item, action, position });
  if (exercise) return exercise({ db, userId, list, act, row: records[0] });
  const page = await list();
  await assert.rejects(new ReviewInbox(db).list(userId), { status: 403 });
  assert.equal((await new ReviewInbox(db, inventory).list(uuid())).taskCount, 0);
  assert.equal((await db.query('SELECT * FROM review_priorities')).length, 0);
  assert.equal((await db.query('SELECT * FROM qa_runs')).length, 0);
  assert.equal(page.taskCount, 2);
  assert.equal(page.decisionCount, 4);
  assert.equal((await list(0, 1)).nextOffset, 1);
  const [first, second] = page.items;
  const once = await act(page, second, 'pin');
  const twice = await act(once, second, 'pin');
  assert.deepEqual(twice, once);
  assert.equal(twice.items[0].taskId, second.taskId);
  assert.deepEqual(await list(), twice);
  await assert.rejects(act(page, first, 'defer'), { status: 409 });
  const both = await act(twice, first, 'pin');
  const moved = await act(both, both.items[1], 'reorder', 0);
  assert.equal((await list()).items[0].taskId, both.items[1].taskId);
  const normal = await act(await act(moved, first, 'unpin'), second, 'unpin');
  assert.deepEqual(normal.items, page.items);
  const skipped = await act(normal, first, 'skip');
  assert((await list()).items[1].skipped);
  const deferred = await act(skipped, second, 'defer');
  assert((await list()).items[1].deferred);
  const resumed = await act(deferred, second, 'resume');
  const row = records.find(r => r.taskId === second.taskId);
  await db.query('DELETE FROM project_members WHERE project_id=$1', [second.projectId]);
  row.revoked = true;
  assert.equal((await list()).taskCount, 1);
  await assert.rejects(act(resumed, second, 'pin'), { status: 409 });
  const active = records.find(r => !r.revoked);
  const current = await list();
  await db.query('UPDATE tasks SET test_description=$1 WHERE id=$2', ['[arc:human-review=none:v1]', active.taskId]);
  assert.equal((await list()).taskCount, 0);
  await assert.rejects(act(current, first, 'pin'), { status: 409 });
  await db.query('UPDATE tasks SET test_description=$1 WHERE id=$2', ['- Priority\n- Discovery', active.taskId]);
  assert.deepEqual(await list(), current);
  for (const change of [{ granted: false }, { progress: { state: 'blocked' } },
    { transition: { ...active.transition, reviews: active.transition.reviews.map(r => ({ ...r, reviewerId: uuid() })) } },
    { transition: { ...active.transition, planRevision: uuid() } },
    { planning: { ...active.planning, review: undefined } }]) {
    const prior = { ...active };
    Object.assign(active, change);
    assert.equal((await list()).taskCount, 0);
    await assert.rejects(act(current, first, 'pin'), { status: 409 });
    Object.assign(active, prior);
  }
  await db.query('INSERT INTO qa_runs VALUES ($1,$2,$3)', [active.projectId, userId,
    { verification: { taskId: active.taskId },
      branches: [{ human: active.transition.reviews.map(({ exceptionId }) => ({ exceptionId, result: 'confirmed' })) }] }]);
  assert.equal((await list()).taskCount, 0);
  await assert.rejects(act(current, first, 'pin'), { status: 409 });
  assert.deepEqual(await db.query('SELECT * FROM qa_queue_items ORDER BY id'), [1,2,3,4,5].map(id => ({ id })));
  assert.deepEqual(await db.query('SELECT DISTINCT status FROM tasks'), [{ status: 'qa_test' }]);
}

async function fixture(db, ownerId, acronym) {
  const projectId = uuid(), taskId = uuid(), workflowId = uuid(), revisionId = uuid();
  const environment = uuid(), build = 'a'.repeat(40), runId = uuid(), before = uuid();
  const origin = 'https://inbox.test', persona = 'tester', branchId = 'main';
  const target = { workflowId, revisionId, environment, build, persona, branchId, stepId: 'load' };
  const task = { projectId, id: taskId, testDescription: '- Priority\n- Discovery', contributions: [] };
  const steps = ['load', 'priority', 'discover', 'end'].map((id, i) => ({
    id, action: ['click', 'manual', 'manual', 'pass'][i], screenId: 'inbox', target: id,
    checkpoint: i === 1 || i === 2 ? 'manual' : 'none', requiresAi: false, preconditions: [], sideEffects: [],
    outcome: { expected: ['visible'], forbidden: ['hidden'], deadlineMs: 100 },
  }));
  const revision = { projectId, workflowId, id: revisionId, revision: 1,
    draft: { module: 'mail', journey: 'Inbox', entry: 'load', personaRefs: [persona],
      environmentRef: environment, setupRef: 'demo', mode: 'offline', provenance: 'fictional',
      screens: [{ id: 'inbox', version: 1, description: 'Inbox' }], budgets: { maxSteps: 5, timeoutMs: 5000 },
      steps, edges: steps.slice(1).map(({ id }, i) => ({ from: steps[i].id, to: id, condition: 'next' })) } };
  const planning = { commit: build, candidates: [{ ...target, available: true, affected: false }],
    outcomes: ['Priority', 'Discovery'].map(key => ({ key, expected: key, forbidden: 'Hidden', manual: key,
      features: [], rules: [], contributors: [], requirementRevision: '1',
      checks: [{ kind: 'ux', required: true, rationale: key }] })) };
  planning.outcomes[0].checks.push({ ...target, kind: 'journey', required: true, evidence: ['before'], rationale: 'Load' });
  const bindings = buildVerificationPlan(task, planning).outcomes.map(({ id, key }, i) => ({
    outcomeId: id, key: 'ux', itemId: 'item-' + i, label: key, prompt: key + '?',
    mode: i ? 'interact' : 'observe', hints: i ? 'hidden' : 'allowed', answers: ['confirmed'], evidence: ['before'],
    checkpoint: { ...target, stepId: steps[i + 1].id, fixtureRevision: '1', expectedState: 'before-' + key },
  }));
  planning.review = { bindings, checkpoints: bindings.map(b => ({ ...b.checkpoint, revision, reviewed: true, authorized: true })) };
  const plan = buildVerificationPlan(task, planning);
  assert.equal(plan.review.status, 'ready');
  const { fingerprint } = plan.outcomes[0].checks[1];
  planning.visits = [{ ...target, projectId, taskId, fingerprint, runId, before, currentBuild: build,
    buildRef: build, status: 'passed', outcome: 'passed', errors: [] }];
  await db.query('INSERT INTO projects VALUES ($1,$2,$3)', [projectId, acronym, { mode: 'assisted', epoch: 1, stopped: false }]);
  await db.query('INSERT INTO project_members VALUES ($1,$2)', [projectId, ownerId]);
  await db.query("INSERT INTO tasks(id,project_id,title,test_description,status,task_number) VALUES ($1,$2,'Inbox',$3,'qa_test',1)",
    [taskId, projectId, task.testDescription]);
  await db.query("INSERT INTO verification_plans VALUES ($1,$2,$3,'[]',1)", [projectId, taskId, plan.revision]);
  await db.manager.insert(QaEnvironment, { id: environment, projectId, kind: 'test', origins: [origin],
    deployedBuild: build, grants: [{ workflowId, accountId: persona, operations: ['navigate'], origin }] });
  const proof = { build, runId, planRevision: plan.revision, evidenceIds: [before] };
  return { projectId, taskId, version: '1', granted: true, guidedReview: true, progress: undefined,
    planning, completion: proof, transition: { ...proof, version: '1', epoch: 1, enrolled: true, environment, fix: null,
      results: [{ fingerprint, observed: 'Priority', classification: 'passed' }],
      reviews: plan.review.decisions.map(d => ({ fingerprint: d.fingerprint, reviewerId: ownerId, exceptionId: uuid() })) },
    snapshot: { project: { id: projectId, acronym, ownerId, approved: true, active: true },
      snapshotAt: new Date().toISOString(), candidateIds: [taskId],
      protection: { approved: true, projectId: uuid(), roots: { 1: uuid(), 79: uuid() } },
      tasks: [{ id: taskId, projectId, originProjectId: projectId, ownerId, status: 'qa_test', activity: 'idle',
        parentTaskId: null, producerTaskId: null, relevant: true, archivedInCycleId: null, childIds: [], isBug: false }] } };
}

module.exports = exercise => withCluster(async options => {
  const db = await new DataSource({ ...options, entities: [QaEnvironment], synchronize: true }).initialize();
  try {
    await db.query(`CREATE TABLE projects(id uuid PRIMARY KEY, acronym text, verification_policy jsonb);
      CREATE TABLE users(id uuid PRIMARY KEY);
      CREATE TABLE project_members(project_id uuid,user_id uuid);
      CREATE TABLE tasks(id uuid PRIMARY KEY, project_id uuid, title text, task_number int, test_description text,
        status text, parent_task_id uuid, plan_code_description text, metadata jsonb, archived_in_cycle_id uuid, is_bug boolean DEFAULT false);
      CREATE TABLE verification_plans(project_id uuid,task_id uuid,revision uuid,authored jsonb,seq int);
      CREATE TABLE qa_runs(project_id uuid,user_id uuid,state jsonb);
      CREATE TABLE qa_queue_items AS SELECT generate_series(1,5) AS id;`);
    await new ReviewInbox1790902142000().up(db);
    await check(db, exercise);
    await new ReviewInbox1790902142000().down(db);
  } finally {
    await db.destroy();
  }
});
if (require.main === module) module.exports().catch(error => { console.error(error); process.exitCode = 1; });
