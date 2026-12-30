const assert = require('node:assert/strict');
const { requestedPlan } = require('../dist/tasks/verification-plan');
const { TasksService } = require('../dist/tasks/tasks.service');
const { VerificationPolicy } = require('../dist/qa-runs/verification-policy');
const { Runner } = require('../dist/qa-runs/runner');
const { MCP_TOOL_REGISTRY } = require('../dist/mcp-tools/mcp-tool-registry');
const { QaRunsController, QaWorkerController } = require('../dist/qa-runs/qa-runs.controller');
const { WorkflowsController } = require('../dist/workflows/workflows.controller');
const { QaRunsModule } = require('../dist/qa-runs/qa-runs.module');
const { BoardCycleSchedulerService } = require('../dist/board-cycles/board-cycle-scheduler.service');
const { EvidenceRetentionSchedulerService } = require('../dist/tasks/evidence-retention-scheduler.service');

async function check() {
  assert.notEqual(process.env.ARC_QA_VERIFICATION, 'on');
  assert.equal(requestedPlan({}), false);
  assert.throws(() => requestedPlan({ verificationPlanVersion: 1 }), { status: 400 });
  const calls = [];
  const tasks = Object.assign(Object.create(TasksService.prototype), {
    findTaskEntity: async () => ({ id: 'task', title: 'Before', status: 'qa_test' }),
    tasksRepository: { save(task) { calls.push('save'); return task; } },
    qaQueueService: { removeTaskFromAllQueues() { calls.push('queue'); } },
    historyRepository: { create: entry => entry, save() { calls.push('history'); } },
    completeAllSubtasks() { calls.push('subtasks'); },
    enrichTaskResponses(rows) { calls.push('read'); return rows; },
    userActivityService: { record() {} }, pushService: { notifyUser() {} },
    qaQueueEvents: { emitTaskIfQueued() {} },
  });
  await tasks.update('user', 'org', 'project', 'task', { title: 'After', status: 'done' });
  assert.deepEqual(calls, ['save', 'queue', 'history', 'subtasks', 'read']);
  const policy = new VerificationPolicy({}, { assertAdmin() {} });
  for (const stopped of [true, false]) {
    await assert.rejects(policy.change('project', 'actor', {
      expectedEpoch: 0, mode: 'classic', stopped, requestId: require('node:crypto').randomUUID(),
    }), { status: 403 });
  }
  await assert.rejects(new Runner().start({ verification: {} }, 'key'), { status: 400 });
  for (const controller of [QaRunsController, QaWorkerController, WorkflowsController]) {
    for (const key of Object.getOwnPropertyNames(controller.prototype)) {
      const path = Reflect.getMetadata('path', controller.prototype[key]);
      assert.doesNotMatch(path ?? '', /verification|reviews|tests|export-preview/);
    }
  }
  assert(!Reflect.getMetadata('controllers', QaRunsModule).some(c => c.name === 'ProductIdeas'));
  for (const name of ['verification_capabilities', 'tests', 'export_preview'])
    assert(!MCP_TOOL_REGISTRY.some(t => t.key === 'workflow_' + name));

  const interval = global.setInterval;
  const prior = process.env.ARC_SKIP_TASK_BOOT_SWEEP;
  try {
    for (const Scheduler of [BoardCycleSchedulerService, EvidenceRetentionSchedulerService]) {
      for (const skip of ['0', '1']) {
        process.env.ARC_SKIP_TASK_BOOT_SWEEP = skip;
        let ticks = 0, hourly;
        global.setInterval = (callback, ms) => { assert.equal(ms, 3600000); hourly = callback; };
        const service = new Scheduler();
        service.tick = () => ticks++;
        service.onModuleInit();
        assert.equal(ticks, skip === '1' ? 0 : 1);
        hourly();
        assert.equal(ticks, skip === '1' ? 1 : 2);
      }
    }
  } finally {
    global.setInterval = interval;
    if (prior === undefined) delete process.env.ARC_SKIP_TASK_BOOT_SWEEP;
    else process.env.ARC_SKIP_TASK_BOOT_SWEEP = prior;
  }
}
check().catch(error => { console.error(error); process.exitCode = 1; });
