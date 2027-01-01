// A project still on the old board: agents can neither start nor change work, and no card row changes.
const assert = require('node:assert/strict');
const { randomUUID: uuid } = require('node:crypto');
const { DataSource } = require('typeorm');
const { withCluster } = require('./pg-cluster');
const { entities } = require('../dist/database/database.config');
const { AgentRunsEventsService } = require('../dist/agent-runs/agent-runs-events.service');
const { BacklogService } = require('../dist/goals/backlog.service');
const { GoalBatchesService } = require('../dist/goals/goal-batches.service');
const { GoalJobsService } = require('../dist/goals/goal-jobs.service');
const { GoalsController } = require('../dist/goals/goals.controller');
const { GoalsEventsService } = require('../dist/goals/goals-events.service');
const { GoalsService } = require('../dist/goals/goals.service');
const { NeedsService } = require('../dist/goals/needs.service');
const { ProjectAccessService } = require('../dist/projects/project-access.service');
const { ProjectsService } = require('../dist/projects/projects.service');
const { TasksService } = require('../dist/tasks/tasks.service');

withCluster(async (options) => {
  const db = await new DataSource({ ...options, entities, synchronize: true }).initialize();
  try {
    const repo = (name) => db.getRepository(name);
    const org = await repo('Organization').save({ name: 'Org', slug: 'org' });
    const user = await repo('User').save({ username: 'wes', passwordHash: 'x' });
    const project = await repo('Project').save({
      organizationId: org.id, name: 'Arc', acronym: 'arc', nextTaskNumber: 1, goalsSince: new Date(),
    });
    await repo('ProjectMember').save({ userId: user.id, projectId: project.id });

    const access = new ProjectAccessService(repo('User'), repo('ProjectMember'), repo('Project'), repo('Organization'));
    const projects = new ProjectsService(repo('Project'), access, db, {});
    const quiet = { record() {}, async notifyUser() {}, async emitTaskIfQueued() {}, async removeTaskFromAllQueues() {} };
    const tasks = new TasksService(repo('Task'), repo('TaskHistoryEntry'), repo('TaskEvidence'),
      projects, access, db, {}, quiet, quiet, quiet, quiet, { attach: async () => {} }, { get: () => undefined });
    const events = new GoalsEventsService();
    const goals = new GoalsService(db, projects, access, tasks, quiet, quiet, events);
    const needs = new NeedsService(db, access, tasks, { async notifyUser() {} }, goals, events);
    const jobs = new GoalJobsService(db, projects, access, goals, events, new AgentRunsEventsService(), needs);
    const batches = new GoalBatchesService(db, projects, access, goals, events);
    const backlog = new BacklogService(db, projects, tasks, goals, events);
    const controller = new GoalsController(goals, needs);

    const me = { id: user.id, username: 'wes' };
    const req = { user: me };
    const scope = [org.id, project.id];
    const who = { mcp_session_id: 's1', agent_name: 'Claude Code' };
    const save = async (item) => (await goals.save(user.id, ...scope, [item]))[0];

    // In work and waiting, made while on goals so that a held job and an untaken batch exist.
    const doing = await save({ title: 'In work', stage: 'ready', jobs: [{ title: 'Half done' }, { title: 'Open' }] });
    const waiting = await save({ title: 'Ready', stage: 'ready' });
    const idea = await save({ title: 'Idea', stage: 'backlog' });
    const held = await jobs.take(me, ...scope, doing.id, who);
    const batch = await batches.create(user.id, ...scope, { goal_ids: [waiting.id], tool: 'claude_code', agents: 1 });
    await repo('Project').update(project.id, { goalsSince: null });

    const rows = () => db.query('SELECT * FROM tasks ORDER BY id');
    const before = await rows();
    const refused = {
      take: () => jobs.take(me, ...scope, doing.id, { ...who, agent_label: 'b' }),
      report: () => jobs.report(me, ...scope, doing.id, {
        job_id: held.job.id, run_id: held.run_id, state: 'done', commit: 'abc', reason: 'no line',
      }),
      start: () => batches.start(me, ...scope, { ...who, goal_ids: [waiting.id] }),
      'take batch': () => batches.take(me, batch.id, who),
      'create batch': () => batches.create(user.id, ...scope, { goal_ids: [waiting.id], tool: 'claude_code', agents: 1 }),
      need: () => needs.open(doing.id, 'decide', {
        question: 'Which provider?', why: 'Money', recommended: 'x', rule: 'Use {answer}.',
        options: [{ id: 'x', label: 'A', good: 'g', bad: 'b' }, { id: 'y', label: 'B', good: 'g', bad: 'b' }],
      }, 'Claude Code'),
      'save new with a change': () => controller.save(...scope, { items: [{ title: 'New' }, { id: idea.id, title: 'Renamed' }] }, req),
      change: () => controller.update(...scope, doing.id, { title: 'Renamed', stage: 'done' }, req),
      'add job': () => controller.addJob(...scope, doing.id, { title: 'More' }, req),
      sort: () => backlog.sort(user.id, ...scope, { items: [{ goalId: idea.id, place: 'next', size: 'small', why: uuid() }] }),
    };
    for (const [name, call] of Object.entries(refused)) {
      await assert.rejects(call, (error) => error.getResponse?.().code === 'ERR-ARC-GOAL-15', name);
      assert.deepEqual(await rows(), before, `${name} changed a card`);
    }
    assert.equal((await repo('GoalBatch').findOneByOrFail({ id: batch.id })).takenAt, null);

    // Reading and adding stay.
    assert.equal((await goals.findOne(user.id, ...scope, doing.id)).id, doing.id);
    assert.equal((await controller.save(...scope, { items: [{ title: 'New' }] }, req)).items.length, 1);
    console.log('goal old board: ok');
  } finally {
    await db.destroy();
  }
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
