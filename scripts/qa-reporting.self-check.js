const assert = require('node:assert/strict');
const { randomUUID: uuid } = require('node:crypto');
const { StreamableFile } = require('@nestjs/common');
const { Reporting, automaticRule } = require('../dist/qa-runs/reporting');
const { Events } = require('../dist/qa-runs/events');
const { QaRun } = require('../dist/qa-runs/qa-run.entity');
const { Task } = require('../dist/tasks/task.entity');
async function check() {
  const project = uuid(),
    id = uuid(),
    user = uuid();
  const diagnosis = {
    findingId: uuid(),
    classification: 'product',
    reason: 'text',
    evidenceRef: uuid(),
  };
  const attempt = {
    stepId: 'total',
    action: 'assert',
    result: 'failed',
    diagnosis,
    observation: { errors: ['text'] },
  };
  const branch = { id: uuid(), persona: 'guest', status: 'failed', attempts: [attempt] };
  const revision = {
    workflowId: uuid(),
    revision: 1,
    draft: {
      journey: 'Forma checkout',
      steps: [{ id: 'total', outcome: { expected: ['$53 including shipping'], forbidden: [] } }],
    },
  };
  const run = {
    id,
    projectId: project,
    userId: user,
    state: {
      revision,
      branches: [branch],
      options: { sourceBinding: 'private' },
      environment: { deployedBuild: 'build' },
    },
  };
  const tasks = [],
    files = [],
    records = new Map();
  let lock = Promise.resolve(),
    interrupted = true,
    unavailable = true;
  const tx = {
    query: async () => [{ acquired: true }],
    findOneBy: async (type, w) =>
      type === QaRun
        ? run
        : type === Task
          ? tasks.find((t) => t.id === w.id)
          : records.get(w.findingId),
    find: async (_, { where }) =>
      [...records.values()].filter((r) => r.key === where.key && r.reportId),
    save: async (row) => records.set(row.findingId, structuredClone(row)),
  };
  const db = {
    manager: tx,
    transaction(fn) {
      const p = lock.then(() => fn(tx));
      lock = p.catch(() => {});
      return p;
    },
  };
  const api = new Reporting(
    db,
    { assertProjectAccess: async () => ({ organizationId: 'org' }) },
    {
      async create(u, o, p, dto, bind) {
        assert.equal(p, project);
        assert.equal(dto.parentTaskId, undefined);
        assert.match(dto.planCodeDescription, /\$53/);
        assert.doesNotMatch(dto.planCodeDescription, /private/);
        const task = { ...dto, id: uuid(), status: 'todo' };
        tasks.push(task);
        await bind(tx, task.id);
        return task;
      },
      async update(u, o, p, id, dto) {
        Object.assign(
          tasks.find((t) => t.id === id),
          dto,
        );
      },
    },
    {
      async list() {
        return files;
      },
      async upload(u, o, p, id, file) {
        if (interrupted) {
          interrupted = false;
          throw Error('interrupted');
        }
        assert.equal(file.buffer.toString(), 'original');
        files.push({ originalFilename: file.originalname });
      },
    },
    {
      async get(_, ref) {
        assert.equal(ref, diagnosis.evidenceRef);
        if (unavailable) throw Error('expired');
        return new StreamableFile(Buffer.from('original'));
      },
    },
  );
  const route = (decision = 'report', destinationProjectId = project) =>
    api.routeFinding(project, user, id, diagnosis.findingId, { decision, destinationProjectId });
  await assert.rejects(route('report', 'foreign'));
  assert.equal((await route('report', null)).status, 'deferred');
  assert.equal((await route()).status, 'deferred');
  unavailable = false;
  assert.equal((await route('auto')).status, 'deferred');
  assert.equal(tasks.length, 0);
  const race = await Promise.allSettled([route(), route()]);
  assert.equal(race.filter((r) => r.status === 'rejected').length, 1);
  assert.equal((await route()).reportId, tasks[0].id);
  assert.equal(tasks[0].isBug, true);
  assert.equal(files.length, 1);
  diagnosis.findingId = uuid();
  branch.id = uuid();
  assert.equal((await route()).status, 'linked');
  assert.equal(tasks.length, 1);
  diagnosis.findingId = uuid();
  diagnosis.classification = 'environment';
  assert.equal((await route()).status, 'deferred');
  assert.equal((await route('dismiss')).status, 'dismissed');
  assert.equal(tasks.length, 1);
  diagnosis.findingId = uuid();
  diagnosis.classification = 'improvement';
  await route();
  assert.ok(!tasks[1].isBug);
  diagnosis.findingId = uuid();
  diagnosis.classification = 'workflow';
  assert.equal((await route()).status, 'created');
  assert.equal(tasks[2].isBug, true);
  assert.match(tasks[2].title, /workflow/);
  process.env.QA_REPORT_RULES = JSON.stringify([
    { projectId: project, workflowId: revision.workflowId, assertion: 'total', threshold: 0.8 },
  ]);
  diagnosis.classification = 'product';
  attempt.evaluation = {
    status: 'available',
    answers: { page: { choice: 'match' }, probabilities: { result: 0.9 } },
  };
  assert.equal(automaticRule(run, attempt), undefined);
  attempt.comparison = {
    expected: 'Version 1.0.0', observed: 'Version 0.9.0', errorCode: 'text',
    ready: true, elapsedMs: 3000, deadlineMs: 3000, locator: 'found',
  };
  assert.equal(automaticRule(run, attempt), 0.8);
  const events = new Events(db, {}, { stagePair: async () => ({ after: diagnosis.evidenceRef }) });
  const queue = {
    createQueryBuilder() { return this; }, insert() { return this; }, into() { return this; },
    values(row) { records.set(row.findingId, row); return this; },
    orIgnore() { return this; }, async execute() {}, async save() {},
  };
  for (const control of require('./expected-failures.json')) {
    const pin = control.expectedFailure;
    const test = structuredClone(run);
    test.projectId = control.projectId;
    test.state.revision.workflowId = control.workflowId;
    test.state.revision.draft.expectedFailure = pin;
    const b = test.state.branches[0], a = b.attempts[0];
    a.stepId = test.state.revision.draft.steps[0].id = pin.stepId;
    a.diagnosis.findingId = uuid();
    a.diagnosis.reason = a.observation.errors[0] = a.comparison.errorCode = pin.errorCode;
    a.comparison.observed = pin.observedValue ?? 'missing';
    process.env.QA_REPORT_RULES = JSON.stringify([{
      projectId: test.projectId, workflowId: control.workflowId, assertion: pin.stepId, threshold: 0.8,
    }]);
    await events.append(queue, test, b, 'failed');
    const row = records.get(a.diagnosis.findingId);
    assert.equal(row.status, 'deferred');
    assert.equal(row.audit.routingReason, 'expected-control');
    assert.equal(automaticRule(test, a), undefined);
  }
  process.env.QA_REPORT_RULES = JSON.stringify([
    { projectId: project, workflowId: revision.workflowId, assertion: 'total', threshold: 0.8 },
  ]);
  for (const patch of [
    { action: 'reset' }, { comparison: { ...attempt.comparison, ready: false } },
    { observation: { errors: ['text', 'unstable'] } }, { result: 'uncertain' },
  ]) assert.equal(automaticRule(run, { ...attempt, ...patch }), undefined);
  diagnosis.findingId = uuid();
  await events.append(queue, run, branch, 'failed');
  assert.equal(records.get(diagnosis.findingId).status, 'queued');
  revision.draft.expectedFailure = { stepId: 'total', errorCode: 'text' };
  assert.equal((await route('auto')).reason, 'expected-control');
  delete revision.draft.expectedFailure;
  assert.equal(tasks.length, 3);
  diagnosis.findingId = uuid();
  branch.request = { id: uuid() };
  await events.append(queue, run, branch, 'failed');
  assert.equal((await route('auto')).reason, 'human-review');
  delete branch.request;
  assert.equal((await route('auto')).reason, 'human-review');
  diagnosis.findingId = uuid();
  branch.persona = 'buyer';
  await events.append(queue, run, branch, 'failed');
  await assert.rejects(route('auto', uuid()));
  let busy = true;
  tx.query = async () => {
    const acquired = !busy;
    busy = false;
    return [{ acquired }];
  };
  const results = await Promise.all([route('auto'), route('auto')]);
  assert.equal(tasks.length, 4);
  for (const row of results) {
    assert.equal(row.reportId, tasks[3].id);
    assert.equal(row.reason, 'reported');
    assert.deepEqual(row.comparison, attempt.comparison);
    assert.equal(row.runId, id);
  }
  attempt.observation.errors = [];
  assert.equal(automaticRule(run, attempt), undefined);
  attempt.evaluation.status = 'unavailable';
  assert.equal(automaticRule(run, attempt), undefined);
}
check().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
