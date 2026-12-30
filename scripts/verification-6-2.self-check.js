const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { withTransition } = require('./verification-1-3.self-check');
const { VerificationPolicy } = require('../dist/qa-runs/verification-policy');
const { classicInstructions } = require('../dist/tasks/verification-plan');
const { parseQaChecklistItems } = require('../dist/tasks/task-qa-checklist.util');

async function check(scenario, { db, repo, tasks, project, change, inventory, queue, initial, record, child }) {
  const { projectId, taskId, actorId, decisionId } = change;
  const original = '## O que verificar\r\n- Revisar pedido  \r\n';
  const [{ snapshot }] = await db.query('SELECT snapshot FROM verification_plans');
  assert.equal(classicInstructions(original, snapshot), original);
  const manual = classicInstructions(null, snapshot);
  assert.equal(parseQaChecklistItems(manual).length, 1);
  assert.match(manual, /Inspect.*ready.*broken/);
  await repo('Task').update(taskId, { testDescription: manual });
  await repo('Task').update(child, { testDescription: original });
  const task = id => repo('Task').findOneByOrFail({ id });
  const access = { ...tasks.projectAccessService, assertAdmin: async id => assert.equal(id, actorId) };
  const policy = new VerificationPolicy(db, access, inventory, tasks.config);
  await db.query(`CREATE TABLE verification_policy_audit(project_id uuid, request_id uuid,
    actor_id uuid, policy jsonb, PRIMARY KEY (project_id, request_id))`);
  const run = (id, target) => ({ id: randomUUID(), projectId: id, userId: actorId, createdAt: new Date(),
    active: true, position: 0, requestId: randomUUID(), fingerprint: 'fixture', state: {
      verification: { epoch: 1, taskId: target }, branches: [{ seq: 1, status: 'leased',
        lease: { worker: 'previous', writePermitted: scenario === 'uncertain' } }, { seq: 1, status: 'ready' }] } });
  const control = run(randomUUID(), randomUUID()), pending = run(projectId, child);
  await repo('QaRun').insert([pending, control]);
  const evidence = await repo('TaskEvidence').find();
  const stop = { mode: 'automated', stopped: true, expectedEpoch: 1, requestId: randomUUID() };
  await record();
  const preview = () => policy.recovery(projectId, actorId, { expectedEpoch: 2 });
  const apply = () => policy.recovery(projectId, actorId, { expectedEpoch: 2, decisionId, confirm: true });
  await assert.rejects(preview, { status: 409 });
  const receipt = await policy.change(projectId, actorId, stop);
  assert.deepEqual(receipt, await policy.change(projectId, actorId, stop));
  assert.equal(receipt.epoch, 2);
  const parked = await repo('QaRun').findOneByOrFail({ id: pending.id });
  assert.deepEqual(parked.state.branches.map(b => b.status),
    [scenario === 'uncertain' ? 'uncertain' : 'stopped', 'stopped']);
  assert.equal(parked.state.branches[0].lease, undefined);
  await assert.rejects(tasks.recordDecision({ ...change, decisionId: randomUUID() }), /Stale/);
  await assert.rejects(policy.recovery(projectId, actorId, { expectedEpoch: 2, decisionId }), { status: 400 });
  if (scenario === 'edited') await repo('Task').update(child, { title: 'Human correction' });
  if (scenario === 'safe') {
    assert.deepEqual((await preview()).safe, [{ id: decisionId, number: 1, status: 'dev_test', queues: 1 }]);
    assert.equal((await task(taskId)).status, 'done');
    await db.query("ALTER TABLE verification_journal ADD CONSTRAINT interrupted CHECK (action <> 'reverse')");
    await assert.rejects(apply, /interrupted/);
    assert.equal((await queue()).length, 1);
    await db.query('ALTER TABLE verification_journal DROP CONSTRAINT interrupted');
    assert.equal((await apply()).outcome, 'reversed');
    assert.equal((await apply()).outcome, 'already-reversed');
    assert.deepEqual(await queue(), initial);
    assert.equal((await task(taskId)).status, 'dev_test');
  } else {
    const reason = scenario === 'edited' ? 'task-version' : 'uncertain';
    assert.equal((await preview()).conflicts[0].reason, reason);
    assert.equal((await apply()).reason, reason);
    assert.equal((await task(taskId)).status, 'done');
    if (scenario === 'edited') assert.equal((await task(child)).title, 'Human correction');
  }
  const classic = await policy.change(projectId, actorId,
    { mode: 'classic', stopped: false, expectedEpoch: 2, requestId: randomUUID() });
  await assert.rejects(apply, { status: 409 });
  await tasks.guardManualDone(db.manager, projectId, taskId);
  if (process.argv[2]) {
    const prior = require('node:module').createRequire(require('node:path').resolve(process.argv[2], 'package.json'));
    const { getDatabaseConfig } = prior('./dist/database/database.config');
    const legacy = await new (prior('typeorm').DataSource)({ ...db.options,
      entities: getDatabaseConfig({ get: () => undefined }).entities, synchronize: false }).initialize();
    try {
      const { VerificationPolicy: Policy } = prior('./dist/qa-runs/verification-policy');
      const { Runner } = prior('./dist/qa-runs/runner');
      const previous = new Policy(legacy, access);
      assert.equal((await previous.board(projectId, actorId)).epoch, classic.epoch);
      for (const [id, text] of [[taskId, manual], [child, original]])
        assert.equal((await legacy.getRepository('Task').findOneByOrFail({ id })).testDescription, text);
      const runner = new Runner(legacy, access, null, null, null, null, null, null, previous);
      await assert.rejects(runner.publish(pending.id, { worker: 'previous', tabId: 'tab' }), /Stale verification/);
    } finally {
      await legacy.destroy();
    }
  }
  assert.deepEqual({ ...await repo('QaRun').findOneByOrFail({ id: control.id }) }, control);
  assert.deepEqual(await repo('TaskEvidence').find(), evidence);
  assert.equal((await task(child)).testDescription, original);
  assert.equal((await task(taskId)).testDescription, manual);
}
async function rehearse() {
  for (const scenario of ['safe', 'edited', 'uncertain'])
    await withTransition(context => check(scenario, context));
}
rehearse().catch(error => { console.error(error); process.exitCode = 1; });
