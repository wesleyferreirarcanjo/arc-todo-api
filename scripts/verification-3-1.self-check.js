const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { buildVerificationPlan, verificationCoverage } = require('../dist/tasks/verification-plan');
const projectId = randomUUID(), taskId = randomUUID(), revisionId = randomUUID();
const task = { id: taskId, projectId, contributions: [] };
const outcome = { key: 'save', expected: 'Saved', forbidden: 'Lost', manual: 'Reload' };
const check = { kind: 'journey', required: true, rationale: 'Persistence', workflowId: randomUUID(),
  revisionId, stepId: 'submit', persona: 'editor', branchId: 'save', environment: 'test',
  build: 'abcdef1', evidence: ['after'], available: true };
const mapping = { ...outcome, features: ['editor'], rules: ['save'], checks: [check],
  contributors: [], requirementRevision: 'r1' };
const impact = { outcomes: [mapping], commit: 'a'.repeat(40), candidates: [{ ...check, affected: true }] };
const plan = buildVerificationPlan(task, impact);
const proof = { ...check, projectId, taskId, runId: randomUUID(), status: 'passed', outcome: 'passed',
  buildRef: check.build, after: 'proof', fingerprint: plan.outcomes[0].checks[0].fingerprint };
const cover = (visit, p = plan) => verificationCoverage(p, [visit]);
assert.equal(cover(proof).complete, true);
assert.throws(() => cover(proof, { ...plan, outcomes: [] }), /snapshot changed/);
assert.equal(cover({ ...proof, errors: ['blocked'] }).complete, false);
assert.equal(cover(proof, buildVerificationPlan(task, { ...impact,
  candidates: [{ ...check, available: false }] })).gaps[0].reason, 'unavailable');
assert.equal(cover(proof, buildVerificationPlan(task, { ...impact,
  outcomes: [{ ...mapping, checks: [{ ...check, required: false }] }] })).complete, false);
for (const change of [{ branchId: 'other' }, { buildRef: 'abcdef2' }, { status: 'skipped' },
  { after: null }, { fingerprint: 'old' }, { persona: 'viewer' }, { stepId: 'other' }]) {
  assert.ok(cover({ ...proof, ...change }).gaps.length);
}
assert.equal(verificationCoverage(buildVerificationPlan(task, { ...impact, outcomes: [] }), []).complete, false);
const draft = buildVerificationPlan(task, { ...impact, candidates: [] });
assert.equal(cover(proof, draft).complete, false);
const human = buildVerificationPlan(task, { ...impact, outcomes: [{ ...mapping,
  checks: [check, { kind: 'ux', required: true, rationale: 'Ease of use' }] }] });
assert.equal(human.humanPrompts.length, 1);
assert.equal(cover(proof, human).complete, false);
const extra = buildVerificationPlan(task, { ...impact, outcomes: [mapping, { ...mapping, key: 'cancel' }] });
assert.notEqual(extra.revision, plan.revision);
assert.equal(cover(proof, extra).gaps.length, 1);
assert.equal(plan.outcomes[0].id, extra.outcomes[0].id);
assert.ok(cover(proof, buildVerificationPlan(task, { ...impact, outcomes: [{ ...mapping, expected: 'New' }] })).gaps.length);

const { DataSource } = require('typeorm');
const { withCluster } = require('./pg-cluster');
const { getDatabaseConfig } = require('../dist/database/database.config');
const { TasksService } = require('../dist/tasks/tasks.service');
const { VerificationPlans1790902137000 } = require('../dist/migrations/1790902137000-VerificationPlans');
async function database(options) {
  const names = ['Task', 'TaskHistoryEntry', 'User', 'Project', 'Organization', 'ProjectMember', 'OrganizationMember'];
  const entities = getDatabaseConfig({ get: () => undefined }).entities.filter(e => names.includes(e.name));
  const db = await new DataSource({ ...options, entities, synchronize: true }).initialize();
  try {
    const migration = new VerificationPlans1790902137000();
    await migration.up(db);
    const repo = name => db.getRepository(name);
    const actor = randomUUID(), organizationId = randomUUID();
    const project = { id: projectId, organizationId, acronym: 'syn', name: 'Synthetic',
      verificationPolicy: { mode: 'assisted', stopped: false, epoch: 1 } };
    await repo('Organization').insert({ id: organizationId, name: 'Synthetic', slug: 'syn' });
    await repo('User').insert({ id: actor, username: 'author', passwordHash: 'unused' });
    await repo('Project').insert(project);
    let planning, eligible = true;
    const inventory = { read: async (tx, pid, user, id) => {
      const tasks = await tx.find('Task', { where: [{ id }, { parentTaskId: id }] });
      return { version: 'v1', granted: false, planning, snapshot: {
        project: { id: pid, acronym: 'syn', ownerId: actor, approved: true, active: eligible },
        protection: { projectId: 'excluded', approved: true, roots: { 1: 'synthetic-one', 79: 'synthetic-two' } },
        snapshotAt: new Date().toISOString(), candidateIds: [id],
        tasks: tasks.map(t => ({ ...t, ownerId: actor, originProjectId: pid, activity: 'idle',
          childIds: tasks.filter(c => c.parentTaskId === t.id).map(c => c.id), producerTaskId: null, relevant: true })),
      } };
    } };
    const service = new TasksService(repo('Task'), repo('TaskHistoryEntry'), null,
      { findOne: async () => project, findAcronymsByIds: async () => new Map([[projectId, 'syn']]) },
      { findPublicUsersByIds: async () => new Map() }, db, null, { record() {} }, null, null, null, null, null, inventory);
    const scope = [actor, organizationId, projectId];
    const opt = { verificationPlanVersion: 1 };
    const input = { ...opt, title: 'Save', testDescription: 'Existing manual QA', verificationOutcomes: [outcome] };
    const created = await service.create(...scope, input);
    assert.equal(created.verificationCoverage.complete, false);
    const read = () => service.findOne(...scope, created.id, '1');
    assert.equal((await read()).verificationPlan.revision, created.verificationPlan.revision);
    assert.equal((await service.findOne(...scope, created.id)).verificationPlan, undefined);
    const update = changes => service.update(...scope, created.id, { ...opt, ...changes });
    await assert.rejects(update({ verificationOutcomes: [{ ...outcome, passed: true }] }));
    planning = impact;
    const refreshed = await update({});
    assert.notEqual(created.verificationPlan.revision, refreshed.verificationPlan.revision);
    const current = { ...proof, taskId: created.id,
      fingerprint: refreshed.verificationPlan.outcomes[0].checks[0].fingerprint };
    planning = { ...impact, visits: [current] };
    assert.equal((await read()).verificationCoverage.complete, true);
    planning = { ...impact, visits: [{ ...current, buildRef: 'abcdef2' }] };
    assert.equal((await read()).verificationCoverage.gaps[0].reason, 'changed');
    planning = { ...impact, visits: [current] };
    assert.equal((await update({})).testDescription, 'Existing manual QA');
    const child = randomUUID();
    await repo('Task').insert({ id: child, projectId, parentTaskId: created.id, title: 'Child',
      taskNumber: 2, planCodeDescription: 'Implement save' });
    assert.equal((await read()).verificationCoverage.saved, false);
    const improved = await update({ verificationOutcomes: [{ ...outcome, expected: 'Changed' }] });
    assert.equal(improved.verificationCoverage.complete, false);
    assert.equal(improved.verificationPlan.contributions[0].implementation, 'Implement save');
    assert.equal(improved.subtasks[0].verificationPlan, undefined);
    assert.equal(improved.testDescription, 'Existing manual QA');
    const rows = await db.query('SELECT snapshot FROM verification_plans ORDER BY seq');
    assert.equal(rows.length, 3);
    assert.deepEqual(rows[0].snapshot, created.verificationPlan);
    eligible = false;
    await assert.rejects(update({ title: 'Rejected' }));
    await assert.rejects(service.create(...scope, input));
    assert.equal(await repo('Task').count(), 2);
    assert.equal((await repo('Task').findOneBy({ id: created.id })).title, 'Save');
    eligible = true;
    const fallback = await service.create(...scope, { ...input, testDescription: undefined });
    assert.match((await repo('Task').findOneByOrFail({ id: fallback.id })).testDescription, /## O que verificar/);
    await migration.down(db);
  } finally {
    await db.destroy();
  }
}
withCluster(database).catch(error => { console.error(error); process.exitCode = 1; });
