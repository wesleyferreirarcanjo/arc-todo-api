// "Take all" and the text for the AI of one system's plan, against a real database.
const assert = require('node:assert/strict');
const { DataSource } = require('typeorm');
const { Reflector } = require('@nestjs/core');
const { withCluster } = require('./pg-cluster');
const { entities } = require('../dist/database/database.config');
const { GoalPlanController } = require('../dist/goals/goal-plan.controller');
const { GoalsEventsService } = require('../dist/goals/goals-events.service');
const { GoalsService } = require('../dist/goals/goals.service');
const { PersonOnlyGuard } = require('../dist/goals/needs.controller');
const { NeedsService } = require('../dist/goals/needs.service');
const { ProjectAccessService } = require('../dist/projects/project-access.service');
const { ProjectsService } = require('../dist/projects/projects.service');
const { TasksService } = require('../dist/tasks/tasks.service');

// Only a person answers; reading the text writes nothing.
for (const [name, guarded] of [['answerAll', true], ['planText', false]]) {
  const guards = new Reflector().get('__guards__', GoalPlanController.prototype[name]) ?? [];
  assert.equal(guards.includes(PersonOnlyGuard), guarded, name);
}

withCluster(async (options) => {
  const db = await new DataSource({ ...options, entities, synchronize: true }).initialize();
  try {
    const repo = (name) => db.getRepository(name);
    const org = await repo('Organization').save({ name: 'Org', slug: 'org' });
    const user = await repo('User').save({ username: 'wes', passwordHash: 'x' });
    const stranger = await repo('User').save({ username: 'other', passwordHash: 'x' });
    const project = await repo('Project').save({ organizationId: org.id, name: 'Arc', acronym: 'arc', nextTaskNumber: 1, goalsSince: new Date() });
    await repo('ProjectMember').save({ userId: user.id, projectId: project.id });

    const access = new ProjectAccessService(repo('User'), repo('ProjectMember'), repo('Project'), repo('Organization'));
    const projects = new ProjectsService(repo('Project'), access, db, {});
    const quiet = { record() {}, async notifyUser() {}, async emitTaskIfQueued() {}, async removeTaskFromAllQueues() {} };
    const tasks = new TasksService(repo('Task'), repo('TaskHistoryEntry'), repo('TaskEvidence'),
      projects, access, db, {}, quiet, quiet, quiet, quiet, { attach: async () => {} }, { get: () => undefined });
    const events = new GoalsEventsService();
    const goals = new GoalsService(db, projects, access, tasks, quiet, quiet, events);
    const needs = new NeedsService(db, access, tasks, quiet, goals, events);
    const scope = [user.id, org.id, project.id];

    const system = await goals.createSystem(...scope, { name: 'Calendar' });
    const other = await goals.createSystem(...scope, { name: 'Payments' });
    const drag = await goals.createSystem(...scope, { name: 'Move by drag', parentId: system.id });
    const days = await goals.createSystem(...scope, { name: 'Days', parentId: system.id, shared: true });
    const [a, b, running, elsewhere] = await goals.save(...scope, [
      { title: 'Move a post', systemId: system.id, featureId: drag.id, stage: 'discuss' },
      { title: 'Days', systemId: system.id, featureId: days.id, stage: 'discuss' },
      { title: 'Built', systemId: system.id, stage: 'running' },
      { title: 'Pix', systemId: other.id, stage: 'discuss' },
    ]);
    const ask = (goal, question) => needs.open(goal.id, 'decide', {
      question, why: 'W', recommended: 'x',
      options: [{ id: 'x', label: 'Undo', good: 'g', bad: 'b' }, { id: 'y', label: 'Ask', good: 'g', bad: 'b' }],
      rule: `${question} {answer}.`,
    }, 'Claude');
    const chosen = await ask(a, 'Already?');
    await needs.answer(user.id, chosen.id, { optionId: 'y' });
    const open = [await ask(a, 'Drag?'), await ask(b, 'Week?')];
    const untouched = [await ask(running, 'Running?'), await ask(elsewhere, 'Pix?')];
    const state = async (need) => (await repo('GoalNeed').findOneByOrFail({ id: need.id })).state;
    const answerOf = async (need) => (await repo('GoalNeed').findOneByOrFail({ id: need.id })).answer;

    const before = await needs.planText(user.id, project.id, system.id);
    assert.match(before, /- Already\?\n  I chose: Ask\n  It means: Good: g\. Bad: b\n  Not chosen: Undo\n- Drag\?\n  Not decided yet \(options: Undo \| Ask\)/);

    await assert.rejects(needs.answerAll(stranger.id, project.id, system.id), (e) => [403, 404].includes(e.getStatus()));
    await assert.rejects(needs.answerAll(user.id, project.id, drag.id), (e) => e.getStatus() >= 400, 'a feature is not a system');

    // One failure takes all of it back.
    await repo('GoalNeed').update(open[1].id, { body: { ...open[1].body, recommended: 'gone' } });
    await assert.rejects(needs.answerAll(user.id, project.id, system.id));
    assert.deepEqual([await state(open[0]), await state(open[1]), await repo('SystemRule').count()], ['open', 'open', 1]);
    await repo('GoalNeed').update(open[1].id, { body: open[1].body });

    const ids = await needs.answerAll(user.id, project.id, system.id);
    assert.deepEqual(ids.sort(), open.map((need) => need.id).sort());
    assert.deepEqual([await answerOf(open[0]), await answerOf(chosen)], [{ optionId: 'x' }, { optionId: 'y' }]);
    assert.deepEqual([await state(untouched[0]), await state(untouched[1])], ['open', 'open']);
    assert.equal(await repo('SystemRule').count(), 3);
    assert.deepEqual(await needs.answerAll(user.id, project.id, system.id), []);

    const { text } = await new GoalPlanController(needs).planText(project.id, system.id, { user });
    const undo = ['  I chose: Undo (recommended)', '  It means: Good: g. Bad: b', '  Not chosen: Ask'];
    // Both were answered together, so their rules come in any order.
    const together = text.split('\n').filter((line) => /^- (Drag|Week)\? Undo\.$/.test(line));
    assert.equal(together.length, 2);
    assert.equal(text, [
      'My plan for the system Calendar',
      '',
      'Arc Todo project: Arc (arc)',
      `System id: ${system.id}`,
      '',
      '#arc-2 Days',
      '- Week?',
      ...undo,
      '',
      'Move by drag: #arc-1 Move a post',
      '- Already?',
      '  I chose: Ask',
      '  It means: Good: g. Bad: b',
      '  Not chosen: Undo',
      '- Drag?',
      ...undo,
      '',
      'Rules of Calendar:',
      '- Already? Ask.',
      ...together,
      '',
      '/arc-todo-goals plan the features of Calendar in Arc Todo project arc. Keep going until every feature has a finish line, steps and what it waits for. Use these answers and rules and do not ask them again.',
    ].join('\n'));

    // Each answer is undone on its own, and takes its rule with it.
    for (const id of ids) await needs.undo(user.id, id);
    assert.deepEqual([await state(open[0]), await state(open[1]), await repo('SystemRule').count()], ['open', 'open', 1]);
    console.log('goal plan: ok');
  } finally {
    await db.destroy();
  }
}).catch((error) => {
  console.error(error);
  process.exit(1);
});
