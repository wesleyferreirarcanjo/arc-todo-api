const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { ServiceUnavailableException } = require('@nestjs/common');
const { Runner } = require('../dist/qa-runs/runner');
const { VerificationPolicy } = require('../dist/qa-runs/verification-policy');
const { buildVerificationPlan } = require('../dist/tasks/verification-plan');
const { compareShadow } = require('../dist/qa-runs/reporting');

async function check() {
  const projectId = randomUUID(), taskId = randomUUID(), userId = randomUUID(), environment = randomUUID();
  const keys = ['miss', 'control', 'alarm', 'blocked', 'wide', 'fixture', 'stale', 'ambiguous', 'ok', 'offline'];
  const candidates = keys.map(key => ({ kind: 'journey', required: true, rationale: key,
    workflowId: randomUUID(), revisionId: randomUUID(), branchId: key, stepId: 'read', persona: 'editor',
    build: 'build-1', environment, evidence: ['after'], affected: key !== 'wide', available: true }));
  const planning = { commit: 'a'.repeat(40), candidates, outcomes: candidates.map(c => ({
    key: c.branchId, expected: '200', forbidden: '500', manual: 'Read', features: [], rules: [],
    contributors: [], requirementRevision: '1', checks: [c],
  })) };
  planning.outcomes[0].checks.push(candidates[0]);
  const plan = buildVerificationPlan({ id: taskId, projectId, contributions: [] }, planning);
  const origin = 'https://synthetic.test';
  const env = { id: environment, projectId, kind: 'test', deployedBuild: 'build-1', origins: [origin],
    grants: candidates.filter(c => c.branchId !== 'blocked').map(c => ({
      workflowId: c.workflowId, accountId: c.persona, origin, operations: ['navigate'] })) };
  const task = { id: taskId, projectId, originProjectId: projectId, parentTaskId: null, producerTaskId: null,
    ownerId: userId, activity: 'idle', childIds: [], relevant: true, status: 'dev_test', isBug: false, archivedInCycleId: null };
  const writes = [], calls = [];
  const forbidden = new Proxy({}, { get: (_, key) => () => { writes.push(key); throw Error(String(key)); } });
  const policy = { mode: 'assisted', stopped: false, epoch: 1 };
  const tx = Object.assign(Object.create(forbidden), {
    query: async sql => {
      if (!sql.startsWith('SELECT')) return forbidden.write();
      if (sql.includes('FROM projects')) return [{ acronym: 'syn', policy }];
      if (sql.includes('FROM tasks')) return [{ id: taskId, parent: null, status: task.status }];
      if (sql.includes('FROM verification_plans')) return [{ revision: plan.revision }];
      throw Error(sql);
    },
    findOneBy: async () => env,
  });
  const db = { transaction: fn => fn(tx) }, access = { assertProjectAccess: async () => {} };
  const scope = { planRevision: plan.revision, environment, build: env.deployedBuild, dataVersion: 'data-1' };
  const shadow = { ...scope, observe: async target => {
    const key = target.branchId;
    calls.push(key);
    if (key === 'offline') throw new ServiceUnavailableException();
    const observed = { control: '404', alarm: '500', ambiguous: 'Bearer private' }[key] ?? '200';
    return { ...target, after: randomUUID(), observed, elapsedMs: 100,
      ...(key === 'fixture' && { issue: 'missing-fixture' }),
      ...(key === 'stale' && { dataVersion: 'old' }) };
  } };
  const inventory = { read: async () => ({ version: 'v1', granted: true, planning, shadow, snapshot: {
    project: { id: projectId, acronym: 'syn', active: true, approved: true, ownerId: userId },
    protection: { approved: true, projectId: 'excluded', roots: { 1: 'one', 79: 'two' } },
    snapshotAt: new Date().toISOString(), candidateIds: [taskId], tasks: [task],
  } }) };
  const revisions = { resolve: async (_, __, ids) => ids.map(id => {
    const c = candidates.find(x => x.revisionId === id);
    return { id, projectId, workflowId: c.workflowId, draft: { personaRefs: ['editor'], environmentRef: environment,
      steps: [{ id: 'read', action: 'assert', sideEffects: [], outcome: { expected: ['200'], forbidden: ['500'] } }],
      ...(c.branchId === 'control' && { expectedFailure: { stepId: 'read', errorCode: 'api-check', observedValue: '404' } }) } };
  }) };
  const runner = new Runner(db, access, revisions, forbidden, forbidden, forbidden, forbidden, forbidden,
    new VerificationPolicy(db, access, inventory));
  assert.equal(typeof runner.shadow, 'function', 'shadow runs must bypass the board and queues');
  const run = () => runner.shadow(projectId, userId, taskId, scope);
  const automated = await run();
  const manual = plan.outcomes.map(o => ({ ...scope, outcomeId: o.id, verdict: o.key === 'miss' ? 'fail' : 'pass',
    steps: 2, elapsedMs: 500 }));
  const report = compareShadow(automated, [...manual, manual[0]]);
  assert.equal(report.missedDefects, 1);
  assert.equal(report.falseAlarms, 1);
  assert.equal(report.agreement, 2);
  assert.equal(report.compared, 4);
  assert.equal(report.total, keys.length);
  assert.equal(report.untestedBranches.length, 6);
  assert.equal(calls.filter(k => k === 'miss').length, 1);
  assert.equal(report.results.at(-1).checks[0].classification, 'environment');
  assert.equal(report.avoidedSteps, 4);
  assert.equal(report.timeSavedMs, 800);
  assert.equal(report.results[1].checks[0].classification, 'negative-control');
  assert.equal(report.results[1].checks[0].observed, '404');
  assert.equal(report.results[5].checks[0].classification, 'missing-fixture');
  assert.ok(!JSON.stringify(report).includes('private'));
  assert.ok(!calls.includes('blocked') && !calls.includes('wide'));
  assert.equal(compareShadow(automated, []).compared, 0);
  assert.equal(compareShadow(automated, [{ ...manual[0], build: 'old' }]).compared, 0);
  assert.equal(compareShadow(automated, [manual[0], { ...manual[0], verdict: 'pass' }]).compared, 0);
  assert.throws(() => compareShadow(structuredClone(automated), manual));
  shadow.widerApproved = true;
  await run();
  assert.ok(calls.includes('wide'));
  calls.length = 0;
  await assert.rejects(runner.shadow(projectId, userId, taskId, { ...scope, dataVersion: 'wrong' }));
  env.deployedBuild = 'old';
  await assert.rejects(run);
  env.deployedBuild = scope.build;
  env.kind = 'production';
  await assert.rejects(run);
  env.kind = 'test';
  task.activity = 'unknown';
  await assert.rejects(run);
  task.activity = 'idle';
  policy.mode = 'classic';
  await assert.rejects(run);
  assert.deepEqual(calls, []);
  assert.deepEqual(writes, []);
}
check().catch(error => { console.error(error); process.exitCode = 1; });
