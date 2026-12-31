// What is sent for goals and for the old board, against a real database: one event, one notification.
const assert = require('node:assert/strict');
const { DataSource } = require('typeorm');
const { withCluster } = require('./pg-cluster');
const { entities } = require('../dist/database/database.config');
const { AgentRunsEventsService } = require('../dist/agent-runs/agent-runs-events.service');
const { GoalsService } = require('../dist/goals/goals.service');
const { GoalsEventsService } = require('../dist/goals/goals-events.service');
const { GoalJobsService } = require('../dist/goals/goal-jobs.service');
const { NeedsService } = require('../dist/goals/needs.service');
const { ProjectAccessService } = require('../dist/projects/project-access.service');
const { ProjectsService } = require('../dist/projects/projects.service');
const { PushDueTodaySchedulerService } = require('../dist/push/push-due-today.scheduler');
const { TasksService } = require('../dist/tasks/tasks.service');

withCluster(async (options) => {
  const db = await new DataSource({ ...options, entities, synchronize: true }).initialize();
  try {
    const repo = (name) => db.getRepository(name);
    const org = await repo('Organization').save({ name: 'Org', slug: 'org' });
    const user = await repo('User').save({ username: 'wes', passwordHash: 'x' });
    const ana = await repo('User').save({ username: 'ana', passwordHash: 'x' });
    const make = async (acronym, goalsSince) => {
      const project = await repo('Project').save(
        { organizationId: org.id, name: acronym, acronym, nextTaskNumber: 1, goalsSince });
      for (const who of [user, ana]) await repo('ProjectMember').save({ userId: who.id, projectId: project.id });
      return project;
    };
    const arc = await make('arc', new Date());
    const old = await make('old', null);

    const sent = [];
    const push = {
      async notifyUser(to, actor, kind, payload) { if (to && to !== actor) sent.push({ to, kind, ...payload }); },
      async listOptedInUserIdsForDueToday() { return [user.id]; },
    };
    // Pushes are built after the answer, so wait for them.
    const taken = async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
      return sent.splice(0);
    };

    const access = new ProjectAccessService(repo('User'), repo('ProjectMember'), repo('Project'), repo('Organization'));
    const projects = new ProjectsService(repo('Project'), access, db, {});
    const quiet = { record() {}, async emitTaskIfQueued() {}, async removeTaskFromAllQueues() {} };
    const tasks = new TasksService(repo('Task'), repo('TaskHistoryEntry'), repo('TaskEvidence'),
      projects, access, db, {}, quiet, push, quiet, quiet, { attach: async () => {} }, { get: () => undefined });
    const events = new GoalsEventsService();
    const goals = new GoalsService(db, projects, access, tasks, quiet, quiet, events, push);
    const needs = new NeedsService(db, access, tasks, push, goals, events);
    const jobs = new GoalJobsService(db, projects, access, goals, events, new AgentRunsEventsService(), needs);

    const me = { id: user.id, username: 'wes' };
    const scope = [org.id, arc.id];
    const save = async (by, item, project = arc) => (await goals.save(by, org.id, project.id, [item]))[0];
    const patch = (by, project, id, status) => tasks.update(by, org.id, project.id, id, { status });

    // The goal routes: moving between stages sends nothing, finishing tells the creator once.
    const goal = await save(user.id, { title: 'Pix', stage: 'backlog', jobs: [{ title: 'Build' }] });
    for (const stage of ['discuss', 'ready', 'running']) await save(ana.id, { id: goal.id, stage });
    assert.deepEqual(await taken(), []);
    await save(ana.id, { id: goal.id, stage: 'done' });
    assert.deepEqual(await taken(), [{
      to: user.id, kind: 'status_gate', title: 'arc', body: 'Finished: Pix', url: '/goals?goal=arc-1',
      taskId: goal.id, displayId: '#arc-1',
    }]);

    // The old card tools on a project on goals: no stage move, one "finished", nothing for a job.
    const card = await save(user.id, { title: 'Card', stage: 'ready', jobs: [{ title: 'A' }, { title: 'B' }] });
    const [job] = await repo('Task').find({ where: { parentTaskId: card.id }, order: { taskNumber: 'ASC' } });
    for (const status of ['in_progress', 'dev_test', 'qa_test']) await patch(ana.id, arc, card.id, status);
    await patch(ana.id, arc, job.id, 'done');
    assert.deepEqual(await taken(), []);
    await patch(ana.id, arc, card.id, 'done');
    let got = await taken();
    assert.deepEqual(got.map((p) => [p.body, p.url]), [['Finished: Card', `/goals?goal=${card.displayId.slice(1)}`]]);

    // An agent finishes a goal under the person's own token: the person is still told, once.
    const small = await save(user.id, { title: 'Small', stage: 'ready', size: 'small', lines: ['Works'], jobs: [{ title: 'Do' }] });
    const run = await jobs.take(me, ...scope, small.id, { mcp_session_id: 's', agent_name: 'Claude' });
    await jobs.report(me, ...scope, small.id, {
      run_id: run.run_id, job_id: run.job.id, state: 'done', proof: { line_id: run.lines[0].id, text: 'Saw it' },
    });
    assert.deepEqual((await taken()).map((p) => [p.to, p.body]), [[user.id, 'Finished: Small']]);

    // Needs you: one notification, and no "finished" for the same event.
    const asking = await save(user.id, { title: 'Ask', stage: 'running' });
    await needs.open(asking.id, 'decide', {
      question: 'Which?', why: 'w', recommended: 'x',
      options: [{ id: 'x', label: 'X', good: 'g', bad: 'b' }, { id: 'y', label: 'Y', good: 'g', bad: 'b' }],
      rule: 'Use {answer}.',
    }, 'Claude');
    assert.deepEqual((await taken()).map((p) => [p.kind, p.url]), [['needs_you', `/goals?goal=${asking.displayId.slice(1)}`]]);

    // The old board is as before.
    const plain = await save(user.id, { title: 'Old', stage: 'ready' }, old);
    await patch(ana.id, old, plain.id, 'qa_test');
    await patch(ana.id, old, plain.id, 'done');
    got = await taken();
    assert.deepEqual(got.map((p) => p.body), ['"Old" moved to QA Test', '"Old" moved to Done']);
    assert.ok(got.every((p) => p.url === `/board?task=${plain.id}`));
    const oldGoal = await save(user.id, { title: 'Moved by goal tools', stage: 'ready' }, old);
    await save(ana.id, { id: oldGoal.id, stage: 'done' }, old);
    assert.deepEqual(await taken(), []);

    // Due dates still remind, and open the goal.
    const due = await save(user.id, { title: 'Due', stage: 'ready' });
    await db.query('UPDATE tasks SET due_date=now() WHERE id=$1', [due.id]);
    await new PushDueTodaySchedulerService(push, repo('Task')).tick();
    assert.deepEqual((await taken()).map((p) => [p.kind, p.url]), [['due_today', `/goals?goal=${due.displayId.slice(1)}`]]);
    console.log('push goals: ok');
  } finally {
    await db.destroy();
  }
});
