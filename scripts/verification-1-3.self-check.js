const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { DataSource } = require('typeorm');
const { withCluster } = require('./pg-cluster');
const { getDatabaseConfig } = require('../dist/database/database.config');
const { TasksService } = require('../dist/tasks/tasks.service');
const { TaskEvidenceService } = require('../dist/tasks/task-evidence.service');
const { TaskLogService } = require('../dist/tasks/task-log.service');
const { BoardCyclesService } = require('../dist/board-cycles/board-cycles.service');
const { EvidenceRetentionSchedulerService } = require('../dist/tasks/evidence-retention-scheduler.service');

async function check(options, exercise) {
  const names = ['Task', 'User', 'TaskEvidence', 'TaskLog', 'Project', 'Organization', 'ProjectMember',
    'OrganizationMember', 'BoardCycle', 'BoardCycleHistoryEntry', 'QaQueueItem', 'QaEnvironment', 'QaRun'];
  const entities = getDatabaseConfig({ get: () => undefined }).entities.filter(e => names.includes(e.name));
  const db = await new DataSource({ ...options, entities, synchronize: true }).initialize();
  try {
    assert.equal(typeof TasksService.prototype.applyUndo, 'function', 'guarded undo missing');
    const { VerificationJournal1790902136000 } = require('../dist/migrations/1790902136000-VerificationJournal');
    const migration = new VerificationJournal1790902136000();
    await migration.up(db);
    const { VerificationPlans1790902137000 } = require('../dist/migrations/1790902137000-VerificationPlans');
    const { VerificationRouting1790902140000 } = require('../dist/migrations/1790902140000-VerificationRouting');
    await new VerificationPlans1790902137000().up(db);
    await new VerificationRouting1790902140000().up(db);
    const repo = name => db.getRepository(name);
    const actorId = randomUUID(), organizationId = randomUUID(), projectId = randomUUID();
    const taskId = randomUUID(), child = randomUUID(), other = randomUUID();
    const project = { id: projectId, organizationId, acronym: 'syn', name: 'Synthetic', nextTaskNumber: 4,
      verificationPolicy: { mode: 'automated', stopped: false, epoch: 1 } };
    await repo('Organization').insert({ id: organizationId, name: 'Synthetic', slug: 'syn' });
    await repo('User').insert({ id: actorId, username: 'owner', passwordHash: 'unused' });
    await repo('Project').insert(project);
    await repo('ProjectMember').insert({ userId: actorId, projectId });
    await repo('Task').insert([taskId, child, other].map((id, i) => ({
      id, projectId, parentTaskId: id === child ? taskId : null, taskNumber: i + 1, title: 'private', status: id === child ? 'done' : 'dev_test',
    })));
    await repo('QaQueueItem').insert([taskId, other].map((id, position) => ({
      taskId: id, userId: actorId, projectId, organizationId, position,
    })));
    await repo('BoardCycle').insert({ projectId, organizationId, startDate: new Date(),
      endDate: new Date(Date.now() + 6 * 86400000) });
    const media = { taskId, uploadedById: actorId, bucket: 'unused', objectKey: 'private',
      originalFilename: 'private', mimeType: 'image/png', sizeBytes: '1' };
    const evidenceId = randomUUID(), logId = randomUUID();
    await repo('TaskEvidence').insert({ ...media, id: evidenceId });
    await repo('TaskLog').insert({ ...media, id: logId });
    const storage = { deleteObjects: async () => {}, isR2Configured: () => false };
    const config = { get: () => '30' };
    const evidence = new TaskEvidenceService(repo('TaskEvidence'), null, storage, config);
    const logs = new TaskLogService(repo('TaskLog'), null, storage, config);
    const cycles = new BoardCyclesService(null, null, null, null, { findOne: async () => project }, null, evidence, logs, db);
    const scheduler = new EvidenceRetentionSchedulerService(evidence, logs, storage);
    const access = { assertProjectAccess: async id => assert.equal(id, actorId, 'owner only') };
    const completion = { runId: randomUUID(), planRevision: randomUUID(), build: 'a'.repeat(40),
      evidenceIds: [evidenceId], logIds: [logId], recoverUntil: new Date(Date.now() + 3600000).toISOString() };
    const { buildVerificationPlan } = require('../dist/tasks/verification-plan');
    const target = { environment: randomUUID(), build: completion.build, workflowId: randomUUID(),
      revisionId: randomUUID(), stepId: 'check', persona: 'guest', branchId: 'main' };
    const origin = 'https://test.example';
    await repo('QaEnvironment').insert({ id: target.environment, projectId, kind: 'test',
      deployedBuild: target.build, origins: [origin], grants: [{ origin, accountId: target.persona,
        workflowId: target.workflowId, operations: ['navigate'] }] });
    const planning = { commit: target.build, candidates: [{ ...target, available: true, affected: true }],
      outcomes: [{ key: 'check', expected: 'ready', forbidden: 'broken', manual: 'Inspect', features: [],
        rules: [], contributors: [child], requirementRevision: '1', checks: [
          { ...target, kind: 'journey', required: true, rationale: 'Required', evidence: ['after'] },
          { kind: 'ux', required: true, rationale: 'Confirm clarity' },
        ] }] };
    const plan = buildVerificationPlan({ projectId, id: taskId, contributions: [{ id: child, implementation: null }] }, planning);
    await db.query(`INSERT INTO verification_plans(project_id,task_id,revision,actor_id,authored,snapshot)
      VALUES ($1,$2,$3,$4,'[]',$5)`, [projectId, taskId, plan.revision, actorId, plan]);
    completion.planRevision = plan.revision;
    const [{ fingerprint }, human] = plan.outcomes[0].checks;
    const visit = { ...target, fingerprint, projectId, taskId, runId: completion.runId, status: 'passed',
      outcome: 'passed', after: evidenceId, buildRef: target.build, currentBuild: target.build, errors: [] };
    planning.visits = [visit];
    const review = { fingerprint: human.fingerprint, reviewerId: actorId, exceptionId: randomUUID(),
      answer: { actorId, result: 'confirmed', evidenceId } };
    const transition = { enrolled: true, epoch: 1, version: 'v1', planRevision: plan.revision, runId: completion.runId,
      environment: target.environment, build: target.build, fix: null, reviews: [review],
      results: [{ fingerprint, observed: 'ready', classification: 'passed' }] };
    const inventory = { read: async tx => ({
      version: 'v1', granted: true, completion, planning, transition,
      snapshot: {
        project: { id: projectId, acronym: 'syn', ownerId: actorId, approved: true, active: true },
        protection: { projectId: 'excluded', approved: true, roots: { 1: 'x', 79: 'y' } },
        snapshotAt: new Date().toISOString(), candidateIds: [taskId],
        tasks: (await tx.find('Task')).map(t => ({ ...t, ownerId: actorId, originProjectId: projectId,
          childIds: t.id === taskId ? [child] : [], activity: 'idle', producerTaskId: null, relevant: true })),
      },
    }) };
    const tasks = Object.assign(Object.create(TasksService.prototype), {
      dataSource: db, projectAccessService: access, verificationInventory: inventory, config,
    });
    const change = { projectId, taskId, actorId, decisionId: randomUUID(), version: 'v1', epoch: 1, ...completion };
    const record = () => tasks.recordDecision(change);
    const preview = () => tasks.previewUndo(projectId, actorId, change.decisionId);
    const apply = () => tasks.applyUndo(projectId, actorId, change.decisionId);
    const queue = () => db.query('SELECT task_id, position FROM qa_queue_items ORDER BY position');
    const initial = await queue();
    if (exercise) return await exercise({ db, repo, tasks, project, change, completion, planning, transition,
      visit, review, child, queue, initial, record, preview, apply, inventory });
    const deadline = change.recoverUntil;
    for (const days of [7, 31]) {
      completion.recoverUntil = change.recoverUntil = new Date(Date.now() + days * 86400000).toISOString();
      await assert.rejects(record, { status: 409 });
    }
    completion.recoverUntil = change.recoverUntil = deadline;
    await assert.rejects(tasks.recordDecision({ ...change, epoch: 2 }), { status: 409 });
    await db.query("UPDATE task_evidence SET created_at=now()-interval '30 days'");
    await assert.rejects(record, /Recovery window unavailable/);
    await db.query('UPDATE task_evidence SET created_at=now()');
    await Promise.all([record(), record()]);
    await assert.rejects(tasks.recordDecision({ ...change, version: 'other' }), /Decision ID already used/);
    await assert.rejects(tasks.previewUndo(projectId, randomUUID(), change.decisionId), /owner only/);
    assert.equal((await preview()).outcome, 'reversible');
    assert.equal((await repo('Task').findOneBy({ id: child })).status, 'done');
    assert.deepEqual(await queue(), [{ task_id: other, position: 0 }]);
    await repo('QaQueueItem').update({ taskId: other }, { position: 1 });
    assert.equal((await apply()).reason, 'queue-version');
    await repo('QaQueueItem').update({ taskId: other }, { position: 0 });
    assert.equal((await apply()).reason, 'queue-version');
    await repo('Task').update(taskId, { title: 'human' });
    assert.equal((await apply()).reason, 'task-version');
    assert.equal((await repo('Task').findOneBy({ id: taskId })).title, 'human');

    // Start a separate decision from a manually reset synthetic board.
    await repo('Task').update(taskId, { status: 'dev_test' });
    await repo('QaQueueItem').update({ taskId: other }, { position: 1 });
    await repo('QaQueueItem').insert({ taskId, userId: actorId, projectId, organizationId, position: 0 });
    change.runId = completion.runId = visit.runId = transition.runId = randomUUID();
    change.decisionId = randomUUID();
    await record();
    await db.query("ALTER TABLE verification_journal ADD CONSTRAINT fail_undo CHECK (action <> 'reverse')");
    await assert.rejects(apply, /fail_undo/);
    assert.deepEqual(await queue(), [{ task_id: other, position: 0 }]);
    assert.equal((await repo('Task').findOneBy({ id: taskId })).status, 'done');
    await db.query('ALTER TABLE verification_journal DROP CONSTRAINT fail_undo');
    assert.deepEqual((await Promise.all([apply(), apply()])).map(r => r.outcome).sort(), ['already-reversed', 'reversed']);
    assert.deepEqual(await queue(), initial);
    assert.equal((await repo('Task').findOneBy({ id: taskId })).status, 'dev_test');
    change.runId = completion.runId = visit.runId = transition.runId = randomUUID();
    change.decisionId = randomUUID();
    await record();
    await repo('Task').update(child, { title: 'human' });
    assert.equal((await apply()).outcome, 'conflict');
    assert.equal((await repo('Task').findOneBy({ id: child })).title, 'human');
    await db.query("UPDATE task_evidence SET created_at=now()-interval '32 days'");
    await scheduler.tick();
    assert.equal(await repo('TaskEvidence').count(), 0);
    assert.equal((await apply()).outcome, 'reconcile');
    assert.equal((await cycles.advanceCycle(actorId, organizationId, projectId)).archivedCount, 2);
    assert.equal(await repo('TaskLog').count(), 0);
    assert.equal((await preview()).reason, 'archived');
    const journal = await db.query('SELECT * FROM verification_journal');
    assert.equal(journal.length, 4);
    assert.doesNotMatch(JSON.stringify(journal), /private|human/);
    await migration.down(db);
  } finally {
    await db.destroy();
  }
}
module.exports = { withTransition: exercise => withCluster(options => check(options, exercise)) };
if (require.main === module) withCluster(check).catch(error => { console.error(error); process.exitCode = 1; });
