const assert = require('node:assert/strict');
const { TasksService } = require('../dist/tasks/tasks.service');
assert.equal(typeof TasksService.prototype.decideTransition, 'function', 'missing server transition gate');
const { randomUUID } = require('node:crypto');
const { withTransition } = require('./verification-1-3.self-check');
module.exports = { withTransition };

async function check({ db, repo, tasks, project, change, completion, planning, transition, visit,
  review, child, queue, initial, record, apply }) {
  const { projectId, taskId, actorId } = change;
  const decide = () => tasks.decideTransition({ ...change, decisionId: randomUUID() });
  const task = () => repo('Task').findOneBy({ id: taskId });
  const policy = overrides => repo('Project').update(projectId,
    { verificationPolicy: { ...project.verificationPolicy, ...overrides } });
  const hold = async (target, patch) => {
    const old = { ...target };
    Object.assign(target, patch);
    assert.equal((await decide()).action, 'hold', JSON.stringify(patch));
    for (const key of Object.keys(patch)) if (!(key in old)) delete target[key];
    Object.assign(target, old);
  };
  await hold(transition, { enrolled: false });
  await hold(transition, { results: [] });
  await hold(transition, { epoch: 2 });
  await hold(transition, { reviews: [] });
  await hold(review, { answer: { ...review.answer, actorId: randomUUID() } });
  await hold(visit, { persona: 'wrong' });
  await hold(visit, { runId: randomUUID() });
  await hold(visit, { after: randomUUID() });
  await hold(visit, { verdict: 'wrong-failure' });
  await hold(visit, { errors: ['blocked'] });
  await hold(planning, { visits: [visit, visit] });
  await hold(transition.results[0], { classification: 'blocked' });
  await hold(transition, { fix: { authorized: true, previousBuild: 'old', previousRunId: randomUUID(),
    failed: visit.fingerprint, impacted: ['missing'] } });
  await repo('QaEnvironment').update(transition.environment, { deployedBuild: 'wrong' });
  await assert.rejects(record, /did not pass/);
  await repo('QaEnvironment').update(transition.environment, { deployedBuild: change.build });
  await repo('Task').update(child, { status: 'dev_test' });
  await assert.rejects(record, /did not pass/);
  await repo('Task').update(child, { status: 'done' });
  tasks.findTaskEntity = task;
  const manual = () => tasks.update(actorId, project.organizationId, projectId, taskId,
    { status: 'done', isBug: false });
  await repo('Task').update(taskId, { isBug: true, bugReason: 'retain' });
  await assert.rejects(manual);
  await assert.rejects(record);
  assert.equal((await task()).bugReason, 'retain');
  await repo('Task').update(taskId, { isBug: false, bugReason: null });
  await policy({ mode: 'assisted' });
  assert.equal((await decide()).recommendation, 'complete');
  await tasks.guardManualDone(db.manager, projectId, taskId);
  await policy({});
  await assert.rejects(manual);
  const runner = db.createQueryRunner();
  await runner.startTransaction();
  try {
    await runner.manager.update('Project', projectId, { verificationPolicy: { ...project.verificationPolicy, stopped: true } });
    const pending = assert.rejects(record, /Stale or unauthorized/);
    await runner.commitTransaction();
    await pending;
  } finally {
    await runner.release();
  }
  await tasks.guardManualDone(db.manager, projectId, taskId);
  await policy({});
  assert.equal((await task()).status, 'dev_test');
  assert.deepEqual(await queue(), initial);
  assert.deepEqual(await db.query('SELECT action FROM verification_journal'), []);

  const answer = review.answer;
  delete review.answer;
  const request = await decide();
  assert.equal(request.action, 'review');
  assert.equal(request.pending[0].exceptionId, review.exceptionId);
  assert.equal((await task()).status, 'qa_test');
  assert.deepEqual(await queue(), initial);
  review.answer = answer;
  await Promise.all([record(), record()]);
  assert.equal((await task()).status, 'done');
  assert.equal((await repo('Task').findOneBy({ id: child })).status, 'done');
  assert.equal((await queue()).length, 1);
  assert.equal((await apply()).outcome, 'reversed');
  assert.equal((await decide()).action, 'hold');
  assert.deepEqual(await queue(), initial);
  change.runId = completion.runId = transition.runId = visit.runId = randomUUID();
  Object.assign(visit, { status: 'failed', outcome: 'failed', errors: ['text'] });
  Object.assign(transition.results[0], { classification: 'product', observed: 'broken' });
  const [one, two] = await Promise.all([decide(), decide()]);
  assert.ok(one.reportId);
  assert.equal(one.reportId, two.reportId);
  const report = await repo('Task').findOneBy({ id: one.reportId });
  assert.equal(report.isBug, true);
  assert.match(report.bugReason, /Expected: ready\nObserved: broken/);
  assert.equal((await task()).status, 'qa_test');
  assert.deepEqual(await queue(), initial);
  assert.deepEqual((await db.query('SELECT action FROM verification_journal ORDER BY recorded_at')).map(r => r.action),
    ['review', 'complete', 'reverse', 'finding']);

  // Rebind the same failing branch and its impacted checks to the newly deployed build.
  const { buildVerificationPlan } = require('../dist/tasks/verification-plan');
  const previousRunId = change.runId, previousBuild = change.build;
  const build = 'b'.repeat(40);
  change.runId = completion.runId = transition.runId = visit.runId = randomUUID();
  change.build = completion.build = transition.build = planning.commit = visit.currentBuild = visit.buildRef = build;
  planning.candidates[0].build = planning.outcomes[0].checks[0].build = build;
  const plan = buildVerificationPlan({ projectId, id: taskId, contributions: [{ id: child, implementation: null }] }, planning);
  change.planRevision = completion.planRevision = transition.planRevision = plan.revision;
  visit.fingerprint = transition.results[0].fingerprint = plan.outcomes[0].checks[0].fingerprint;
  Object.assign(visit, { status: 'passed', outcome: 'passed', errors: [] });
  Object.assign(transition.results[0], { classification: 'passed', observed: 'ready' });
  await db.query(`INSERT INTO verification_plans(project_id,task_id,revision,actor_id,authored,snapshot)
    VALUES ($1,$2,$3,$4,'[]',$5)`, [projectId, taskId, plan.revision, actorId, plan]);
  await repo('QaEnvironment').update(transition.environment, { deployedBuild: build });
  assert.equal((await decide()).action, 'hold');
  transition.fix = { authorized: true, previousRunId, previousBuild, failed: visit.fingerprint, impacted: [] };
  assert.equal((await decide()).action, 'hold');
  await repo('Task').update(report.id, { status: 'done', isBug: false, bugReason: null });
  assert.equal((await decide()).action, 'hold');
  const media = await repo('TaskEvidence').findOneBy({ id: visit.after });
  visit.after = review.answer.evidenceId = randomUUID();
  review.exceptionId = randomUUID();
  change.evidenceIds = completion.evidenceIds = [visit.after];
  await repo('TaskEvidence').insert({ ...media, id: visit.after, objectKey: 'retest' });
  assert.equal((await decide()).action, 'complete');
}
if (require.main === module) withTransition(check).catch(error => { console.error(error); process.exitCode = 1; });
