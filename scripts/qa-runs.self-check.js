const assert = require('node:assert/strict');
const { Runner } = require('../dist/qa-runs/runner');

async function check() {
  const { recordVerdict, comparisonFor } = require('../dist/qa-runs/diagnosis');
  const controls = require('./expected-failures.json');
  const geometry = { width: 900, height: 600 };
  function observe(pin, changes = {}, stepId = pin.stepId, width = 900) {
    const { errorCode, observedValue } = pin;
    const expected = errorCode === 'api-check' ? '200' : errorCode === 'missing' ? 'Sair' : 'previous';
    const comparison = {
      errorCode, expected, observed: observedValue ?? 'missing',
      ...(errorCode === 'api-check' ? { httpStatus: Number(observedValue) } :
        { locator: errorCode === 'missing' ? 'missing' : 'found' }),
      ready: true, elapsedMs: 3000, deadlineMs: 3000, ...changes,
    };
    const step = { id: stepId, outcome: { expected: [expected], deadlineMs: 3000 } };
    const attempt = { stepId, result: 'failed', action: 'assert', observation: { errors: [errorCode] },
      comparison: comparisonFor(comparison, step, pin, { ...geometry, width }) };
    const branch = { status: 'failed', attempts: [attempt] };
    recordVerdict(branch, pin);
    assert.equal(branch.status, 'failed');
    return branch.verdict;
  }
  for (const { expectedFailure } of controls)
    assert.equal(observe(expectedFailure), 'matched');
  const http = controls[2].expectedFailure;
  assert.equal(observe(http, { observed: '401', httpStatus: 401 }), 'wrong-failure');
  assert.equal(observe(http, {}, 'step-1'), 'wrong-failure');
  const missing = controls[4].expectedFailure;
  assert.equal(observe(missing, {}, 'step-2', 0), 'inconclusive');
  assert.equal(observe(missing, { elapsedMs: 2999 }), 'inconclusive');
  assert.equal(observe(missing, { ready: false }), 'inconclusive');
  const passed = { status: 'passed', attempts: [{ result: 'passed' }] };
  recordVerdict(passed, http);
  assert.equal(passed.verdict, 'unexpected-pass');
  const { QaRunsController } = require('../dist/qa-runs/qa-runs.controller');
  const { Schedules } = require('../dist/qa-runs/schedules');
  const scheduleAccess = { assertProjectAccess: async () => {}, assertAdmin: async () => {} };
  const id = crypto.randomUUID();
  const service = new Schedules({ query: async (_, args) => {
    assert.deepEqual(args, ['project', 'other', id, false]);
    return [[], 0];
  } }, null, scheduleAccess);
  const controller = new QaRunsController(null, null, null, null, service);
  await assert.rejects(controller.updateSchedule('project', { user: { id: 'other' } }, id,
    { enabled: false }), { status: 404 });
  const rows = [];
  const manager = {
    query: async () => [],
    find: async (_, { where }) =>
      rows.filter((row) => Object.entries(where).every(([k, v]) => row[k] === v)),
    findOne: async (...args) => (await manager.find(...args))[0],
    insert: async (_, batch) => rows.push(...batch),
    save: async (row) => row,
  };
  const db = { transaction: (fn) => fn(manager) };
  const revisions = {
    resolve: async (_, __, refs) =>
      refs.map((id) => ({
        id,
        projectId: 'forma',
        workflowId: 'checkout',
        revision: 1,
        draft: {
          entry: 'buy',
          setupRef: 'guest',
          environmentRef: 'preview',
          budgets: { maxSteps: 8, timeoutMs: 300000 },
          steps: [
            { id: 'buy', action: 'click', outcome: { expected: ['receipt'] }, checkpoint: 'manual', sideEffects: ['order'] },
            { id: 'ok', action: 'pass', outcome: { expected: ['done'] }, sideEffects: [] },
          ],
          edges: [{ from: 'buy', to: 'ok' }],
        },
      })),
  };
  const env = {
    resolve: async () => ({
      id: 'preview',
      projectId: 'forma',
      deployedBuild: 'a1',
      kind: 'production',
      origins: ['https://forma.test'],
      grants: [
        {
          accountId: 'guest',
          workflowId: 'checkout',
          origin: 'https://forma.test',
          operations: ['submit'],
        },
      ],
    }),
  };
  const runner = new Runner(
    db,
    { assertProjectAccess: async () => {} },
    revisions,
    env,
    new (require('../dist/qa-runs/policy').QaPolicy)(),
    { revoke() {} },
  );
  const request = {
    projectId: 'forma',
    userId: 'me',
    revisionRefs: [crypto.randomUUID()],
    personas: ['guest'],
    environmentRef: 'preview',
    strategy: 'strict',
    mode: 'offline',
    supervision: 'autonomous',
  };
  const ids = await runner.start(request, 'first');
  assert.deepEqual(await runner.start(request, 'first'), ids);
  assert.equal(rows.length, 1);
  const claim = () => runner.claim('worker', ['remote', 'offline']);
  const finish = (lease, result) =>
    runner.advance(lease.runId, lease.branchId, lease.seq, {
      leaseId: lease.leaseId,
      worker: 'worker',
      result,
    });
  const reset = await claim();
  assert.equal(reset.step.action, 'reset');
  await finish(reset, 'reset');
  assert.equal(await claim(), null);
  const branch = rows[0].state.branches[0];
  assert.equal(branch.status, 'manual');
  await assert.rejects(finish(reset, 'passed'));
  await runner.checkpoint('forma', 'me', ids[0], branch.id, branch.seq);
  const buy = await claim();
  assert.equal(buy.step.id, 'buy');
  const authorize = () =>
    runner.authorize(buy.runId, {
      worker: 'worker',
      leaseId: buy.leaseId,
      branchId: buy.branchId,
      expectedSeq: buy.seq,
      operation: 'submit',
      consequence: 'create order',
      observation: {
        origin: 'https://forma.test',
        tabId: '1',
        target: 'buy',
        state: 'original',
        consent: true,
        manual: false,
      },
    });
  assert.equal((await authorize()).decision, 'challenge');
  await runner.approve('forma', 'me', ids[0], branch.challenge.id);
  let orders = 0;
  if ((await authorize()).decision === 'allow') orders++;
  assert.equal((await authorize()).decision, 'challenge');
  branch.lease.until = Date.now() - 1;
  if ((await claim())?.step.id === 'buy') orders++;
  assert.equal(orders, 1);
  await assert.rejects(finish(buy, 'passed'));
  assert.equal(branch.status, 'uncertain');
  const [other] = await runner.start(request, 'second');
  const next = await claim();
  assert.equal(next.runId, other);
  await runner.stop('forma', 'me', other);
  await assert.rejects(finish(next, 'reset'));
  assert.equal(await claim(), null);
  const [mixed] = await runner.start({ ...request, personas: ['guest', 'sibling'] }, 'mixed');
  const firstBranch = rows.find(r => r.id === mixed).state.branches[0];
  await finish(await claim(), 'reset');
  await runner.checkpoint('forma', 'me', mixed, firstBranch.id, firstBranch.seq);
  const uncertain = await claim();
  firstBranch.lease.until = 0;
  assert.equal(await claim(), null);
  assert.equal(firstBranch.status, 'uncertain');
  assert.equal((await claim()).persona, 'sibling');
  await assert.rejects(finish(uncertain, 'passed'));
  await runner.stop('forma', 'me', mixed);
  const [readId] = await runner.start({ ...request, personas: ['guest','other'], budgets: { maxRetries: 1 } }, 'read');
  const read = rows.find(r => r.id === readId);
  Object.assign(read.state.revision.draft.steps[0], {action: 'assert', checkpoint: 'none', sideEffects: []});
  await finish(await claim(), 'reset');
  const lost = await claim();
  read.state.branches[0].lease.until = 0;
  assert.equal(await claim(), null);
  const retry = await claim();
  assert.equal(retry.step.action, 'assert');
  assert.notEqual(lost.leaseId, retry.leaseId);
  await assert.rejects(finish(lost, 'passed'));
  read.state.branches[0].lease.until = 0;
  await claim();
  assert.equal(read.state.branches[0].status, 'failed');
  assert.equal((await claim()).persona, 'other');
  await runner.stop('forma','me',readId);
  await runner.start({ ...request, browser: 'local' }, 'local');
  const target = { workflowId: 'checkout', revision: 1, stepIndex: 0 };
  const local = (worker, changes) =>
    runner.claim(worker, ['local', 'offline'], 'me', { ...target, ...changes });
  assert.equal(await local('tab7', { revision: 2 }), null);
  assert.equal(await local('tab7', { stepIndex: 1 }), null);
  const first = await local('tab7');
  assert.equal(first.step.action, 'reset');
  await runner.advance(first.runId, first.branchId, first.seq,
    { worker: 'tab7', leaseId: first.leaseId, result: 'reset' }, 'me');
  await runner.checkpoint('forma', 'me', first.runId, first.branchId, first.seq + 1);
  assert.equal(await local('tab8'), null);
  assert.equal((await local('tab7')).step.id, 'buy');

  const production = env.resolve;
  env.resolve = async () => ({ ...await production(), kind: 'test' });
  const matrix = { ...request, viewportPlan: { widths: [1024], discover: true } };
  await assert.rejects(runner.start(matrix, 'unsafe'), /approved isolated reset/);
  const resolve = revisions.resolve;
  revisions.resolve = async (...args) => {
    const selected = await resolve(...args);
    selected[0].draft.steps[0] = { id: 'buy', action: 'navigate', outcome: { expected: [] }, sideEffects: [] };
    return selected;
  };
  const [run] = await runner.start(matrix, 'matrix');
  assert.equal(await claim(), null);
  const acquire = () => runner.claim('worker', ['remote', 'offline', 'viewports']);
  const initial = await acquire();
  assert.equal(initial.viewport.width, 1024);
  await finish(initial, 'reset');
  const nav = await acquire();
  await runner.advance(run, nav.branchId, nav.seq, {
    worker: 'worker', leaseId: nav.leaseId, result: 'passed',
    discovery: { widths: [1022, 1023, 1024, 1022], issues: [] },
  });
  const progress = await runner.progress('forma', 'me', run);
  assert.deepEqual(progress.viewportPlan.widths, [1022, 1023, 1024]);
  assert.deepEqual(progress.branches.map(b => b.viewport.width), [1024, 1022, 1023]);
  const end = await acquire();
  await finish(end, 'failed');
  const following = await acquire();
  assert.equal(following.step.action, 'reset');
  assert.equal(following.viewport.width, 1022);
  await runner.stop('forma', 'me', run);
  const stopped = await runner.progress('forma', 'me', run);
  assert.deepEqual(stopped.viewportPlan.skipped.map(s => [s.width, s.reason]), [
    [1022, 'stopped'], [1023, 'stopped'],
  ]);
}
check().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

// Pass a disposable local PostgreSQL port to exercise real row locks and time-zone rules.
async function schedules(port) {
  const { DataSource } = require('typeorm');
  const { ForbiddenException } = require('@nestjs/common');
  const { QaRun } = require('../dist/qa-runs/qa-run.entity');
  const { Schedules } = require('../dist/qa-runs/schedules');
  const { QaRuns1790902089000 } = require('../dist/migrations/1790902089000-QaRuns');
  const { QaEvents1790902098000 } = require('../dist/migrations/1790902098000-QaEvents');
  const { QaEvidence1790902113000 } = require('../dist/migrations/1790902113000-QaEvidence');
  const { QaSchedules1790902114000 } = require('../dist/migrations/1790902114000-QaSchedules');
  const schema = 'schedule_' + crypto.randomUUID().replaceAll('-', '');
  const db = await new DataSource({
    type: 'postgres', host: '127.0.0.1', port, username: 'postgres', database: 'postgres',
    entities: [QaRun], extra: { options: '-c search_path=' + schema },
  }).initialize();
  await db.query('CREATE SCHEMA ' + schema);
  try {
    const project = crypto.randomUUID(), owner = crypto.randomUUID(), envId = crypto.randomUUID();
    const revisionRefs = [crypto.randomUUID(), crypto.randomUUID()];
    await db.query('CREATE TABLE projects(id uuid PRIMARY KEY); CREATE TABLE users(id uuid PRIMARY KEY)');
    await db.query('INSERT INTO projects VALUES ($1)', [project]);
    await db.query('INSERT INTO users VALUES ($1)', [owner]);
    await new QaRuns1790902089000().up(db);
    await new QaEvents1790902098000().up(db);
    await new QaEvidence1790902113000().up(db);
    await new QaSchedules1790902114000().up(db);
    let revoked = false;
    const access = { assertProjectAccess: async () => {}, assertAdmin: async () => { if (revoked) throw new ForbiddenException(); } };
    const origin = 'https://example.test';
    const env = { id: envId, projectId: project, kind: 'test', origins: [origin], deployedBuild: 'a1',
      grants: [{ accountId: 'guest', workflowId: 'flow', origin, operations: ['navigate'] }] };
    const environments = { resolve: async () => env };
    const revisions = { resolve: async () => revisionRefs.map(id => ({
      id, workflowId: 'flow', projectId: project, draft: {
        setupRef: 'guest', entry: 'done', environmentRef: envId, budgets: {maxSteps: 5, timeoutMs: 60000},
        steps: [{ id: 'done', action: 'pass', target: 'page', sideEffects: [], outcome: {expected: ['Ready']} }],
      },
    })) };
    const runner = new Runner(db, access, revisions, environments);
    const scheduler = () => {
      const service = new Schedules(db,runner,access,environments,revisions);
      service.recipes = async () => revisionRefs.map(revisionId => ({
        projectId: project, environmentId: envId, revisionId, origin, persona: 'guest', setupRef: 'guest',
        steps: { done: {action: 'pass',target: 'page',expect: {selector: 'p', text: 'Ready'}} },
      }));
      return service;
    };
    const service = scheduler();
    const input = {environmentRef: envId,revisionRefs,personas: ['guest'],cadence: 'daily',
      nextDueAt: new Date(Date.now()+60000).toISOString(),timeZone: 'America/New_York',enabled: true};
    process.env.QA_SCHEDULES_ENABLED = 'false';
    await assert.rejects(service.create(project,owner,input));
    process.env.QA_SCHEDULES_ENABLED = 'true';
    revoked = true;
    await assert.rejects(service.create(project,owner,input));
    revoked = false;
    env.kind = 'production';
    await assert.rejects(service.create(project,owner,input));
    env.kind = 'test';
    const row = await service.create(project,owner,input);
    await assert.rejects(service.update(project,crypto.randomUUID(),row.id,{enabled:false}));
    assert.equal((await service.update(project,owner,row.id,{enabled:false})).status,'paused');
    await service.update(project,owner,row.id,{enabled:true});
    await db.query("UPDATE qa_schedules SET anchor='2023-07-01T13:00:00Z',next_due_at='2023-07-01T13:00:00Z'");
    await Promise.all([service.tick(),scheduler().tick()]);
    await scheduler().tick();
    const [ran] = await service.list(project,owner);
    assert.equal(ran.status,'active');
    assert.equal(ran.runIds.length,2);
    assert.equal((await db.query('SELECT FROM qa_schedule_occurrences')).length,1);
    assert.equal((await db.query('SELECT FROM qa_runs')).length,2);
    assert.ok(ran.nextDueAt > new Date());
    const hour = new Intl.DateTimeFormat('en-US',{timeZone:input.timeZone,hour:'numeric',hourCycle:'h23'});
    assert.equal(hour.format(ran.nextDueAt),'09');
    await db.query("UPDATE qa_schedules SET next_due_at=now()-interval '1 hour'");
    revoked = true;
    await service.tick();
    revoked = false;
    assert.equal((await service.list(project,owner))[0].reason,'Owner access revoked.');
    assert.equal((await db.query('SELECT FROM qa_runs')).length,2);
    const once = await service.create(project,owner,{...input,cadence:'once'});
    await db.query("UPDATE qa_schedules SET next_due_at=now() WHERE id=$1",[once.id]);
    env.origins = ['https://changed.test'];
    await service.tick();
    const [blocked] = await service.list(project,owner,once.id);
    assert.equal(blocked.nextDueAt,null);
    assert.equal(blocked.status,'blocked');
    assert.equal((await db.query('SELECT FROM qa_runs')).length,2);
  } finally {
    await db.query('DROP SCHEMA ' + schema + ' CASCADE');
    await db.destroy();
  }
}
if (process.argv[2]) schedules(Number(process.argv[2])).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
