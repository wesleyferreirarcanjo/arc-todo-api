// Charts for projects on goals against a real database, with fixed data.
const assert = require('node:assert/strict');
const { DataSource } = require('typeorm');
const { withCluster } = require('./pg-cluster');
const { entities } = require('../dist/database/database.config');
const { AnalyticsService } = require('../dist/analytics/analytics.service');

withCluster(async (options) => {
  const db = await new DataSource({ ...options, entities, synchronize: true }).initialize();
  try {
    const repo = (name) => db.getRepository(name);
    const org = await repo('Organization').save({ name: 'Org', slug: 'org' });
    const user = await repo('User').save({ username: 'wes', passwordHash: 'x' });
    const project = (acronym) => repo('Project').save({ organizationId: org.id, name: acronym, acronym, nextTaskNumber: 1 });
    const arc = await project('arc');
    const old = await project('old');

    let number = 0;
    const card = async (owner, status, stage, updatedAt, extra = {}) => {
      const task = await repo('Task').save({
        projectId: owner.id, taskNumber: (number += 1), title: `t${number}`, status, goalStage: stage,
        createdById: user.id, ...extra,
      });
      await db.query('UPDATE tasks SET created_at=$2, updated_at=$3 WHERE id=$1', [task.id, '2026-06-01T12:00:00Z', updatedAt]);
      return task;
    };
    const moved = (task, status, at) => repo('UserActivity').save({
      organizationId: org.id, actorUserId: user.id, action: 'task.status_changed', entityType: 'task', entityId: task.id,
      summary: 's', metadata: { status, projectId: task.projectId }, createdAt: new Date(at),
    });

    // Two finished in the week of 1 June, one in the week of 8 June, one of them a job.
    const goal = await card(arc, 'done', 'done', '2026-06-02T12:00:00Z');
    await card(arc, 'done', 'done', '2026-06-03T12:00:00Z', { parentTaskId: goal.id });
    await card(arc, 'done', 'done', '2026-06-09T12:00:00Z');
    await card(arc, 'todo', 'backlog', '2026-06-09T12:00:00Z');
    await card(arc, 'todo', 'discuss', '2026-06-09T12:00:00Z');
    await card(arc, 'todo', 'ready', '2026-06-09T12:00:00Z');
    const running = await card(arc, 'qa_test', 'running', '2026-06-09T12:00:00Z');
    await card(arc, 'todo', 'ready', '2026-06-09T12:00:00Z', { parentTaskId: running.id });
    const waiting = await card(old, 'dev_test', 'running', '2026-06-09T12:00:00Z');
    await card(old, 'todo', 'backlog', '2026-06-09T12:00:00Z');

    // Two open needs on one goal count once.
    for (const kind of ['decide', 'approve']) {
      await repo('GoalNeed').save({ taskId: running.id, kind, body: {}, askedBy: 'Claude' });
    }
    // Running without a break: 1 h in progress + 1 h dev test + 1 h qa test is one stay of 3 h.
    await moved(running, 'todo', '2026-06-02T08:00:00Z');
    await moved(running, 'in_progress', '2026-06-02T09:00:00Z');
    await moved(running, 'dev_test', '2026-06-02T10:00:00Z');
    await moved(running, 'qa_test', '2026-06-02T11:00:00Z');
    await moved(running, 'done', '2026-06-02T12:00:00Z');
    await moved(waiting, 'dev_test', '2026-06-02T09:00:00Z');
    await moved(waiting, 'qa_test', '2026-06-02T11:00:00Z');

    const service = new AnalyticsService(...['Task', 'Project', 'Organization', 'User', 'UserActivity',
      'TaskHistoryEntry', 'BoardCycleHistoryEntry', 'TaskBugFlagDossier'].map(repo));
    const window = { period: 'custom', from: '2026-06-01', to: '2026-07-31' };
    const summary = (scope = {}) => service.getSummary({ ...window, ...scope });
    const perWeek = (s) => s.trend.buckets.filter((b) => b.tasksCompleted).map((b) => [b.date, b.tasksCompleted]);
    const hour = 3_600_000;

    const before = await summary({ projectId: arc.id });
    assert.equal(before.goals, undefined, 'a project on the old board answers as before');
    assert.deepEqual(perWeek(before), [['2026-06-01', 2], ['2026-06-08', 1]]);
    assert.equal(before.byStatus.qa_test, 1);

    await db.query('UPDATE projects SET goals_since=now() WHERE id=$1', [arc.id]);

    const after = await summary({ projectId: arc.id });
    assert.deepEqual(perWeek(after), perWeek(before), 'finished per week');
    assert.deepEqual(after.growth.tasksCompleted, before.growth.tasksCompleted);
    assert.equal(after.goals.oldBoard, false);
    // Goals only: a job is inside its goal, as on the page.
    assert.deepEqual(after.goals.byStage, { backlog: 1, discuss: 1, ready: 1, running: 1, done: 2 });
    assert.equal(after.goals.needsYou, 1);
    assert.deepEqual(after.goals.dwell.running, { averageMs: 3 * hour, sampleSize: 1 });
    assert.deepEqual(after.goals.dwell.notStarted, { averageMs: hour, sampleSize: 1 });
    assert.deepEqual(after.goals.longestStay, { label: 'Running', averageMs: 3 * hour, sampleSize: 1 });
    assert.deepEqual(Object.values(after.byStatus), [0, 0, 0, 0, 0]);

    const mixed = await summary({ organizationId: org.id });
    assert.equal(mixed.goals.oldBoard, true);
    assert.deepEqual(mixed.byStatus, { todo: 1, in_progress: 0, dev_test: 1, qa_test: 0, done: 0 });
    assert.equal(mixed.averageMsInDevTest, 2 * hour, 'old board times are the old projects only');
    assert.equal(mixed.averageMsInQaTest, null);
    assert.deepEqual(mixed.goals.byStage, after.goals.byStage);
    assert.equal((await summary({ projectId: old.id })).goals, undefined);
    console.log('analytics goals: ok');
  } finally {
    await db.destroy();
  }
});
