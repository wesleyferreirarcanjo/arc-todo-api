// The backlog routes against a real database: the Goals and GoalTips rows, Undo and the AI's limits.
const assert = require('node:assert/strict');
const { randomUUID: uuid } = require('node:crypto');
const { plainToInstance } = require('class-transformer');
const { validate } = require('class-validator');
const { DataSource } = require('typeorm');
const { withCluster } = require('./pg-cluster');
const { entities } = require('../dist/database/database.config');
const { BacklogService } = require('../dist/goals/backlog.service');
const { BulkGoalsDto, SortBacklogDto } = require('../dist/goals/dto/backlog.dto');
const { SaveGoalsDto } = require('../dist/goals/dto/goal.dto');
const { GoalsService } = require('../dist/goals/goals.service');
const { GoalTips1790902150000 } = require('../dist/migrations/1790902150000-GoalTips');
const { ProjectAccessService } = require('../dist/projects/project-access.service');
const { ProjectsService } = require('../dist/projects/projects.service');
const { TasksService } = require('../dist/tasks/tasks.service');

const strict = { whitelist: true, forbidNonWhitelisted: true };
/** What the validation pipe hands the service. */
async function body(type, plain) {
  const dto = plainToInstance(type, JSON.parse(JSON.stringify(plain)));
  assert.deepEqual(await validate(dto, strict), []);
  return dto;
}

withCluster(async (options) => {
  const db = await new DataSource({ ...options, entities, synchronize: true }).initialize();
  try {
    // The real migration, over the table synchronize made.
    await db.query('DROP TABLE goal_tips');
    await new GoalTips1790902150000().up(db.createQueryRunner());

    const repo = (name) => db.getRepository(name);
    const org = await repo('Organization').save({ name: 'Org', slug: 'org' });
    const user = await repo('User').save({ username: 'wes', passwordHash: 'x' });
    const project = await repo('Project').save({ organizationId: org.id, name: 'Post Infinito', acronym: 'pi', nextTaskNumber: 1 });
    await repo('ProjectMember').save({ userId: user.id, projectId: project.id });

    const access = new ProjectAccessService(repo('User'), repo('ProjectMember'), repo('Project'), repo('Organization'));
    const projects = new ProjectsService(repo('Project'), access, db, {});
    const quiet = { record() {}, async notifyUser() {}, async emitTaskIfQueued() {}, async removeTaskFromAllQueues() {} };
    const tasks = new TasksService(repo('Task'), repo('TaskHistoryEntry'), repo('TaskEvidence'),
      projects, access, db, {}, quiet, quiet, quiet, quiet, { attach: async () => {} }, { get: () => undefined });
    const goals = new GoalsService(db, projects, access, tasks, quiet, quiet);
    const sent = [];
    const events = { goal: (projectId, id) => sent.push(id) };
    const backlog = new BacklogService(db, projects, tasks, goals, events);
    const scope = [user.id, org.id, project.id];

    const save = async (...items) => goals.save(...scope, (await body(SaveGoalsDto, { items })).items);
    const bulk = async (ids, action, rows) =>
      (await backlog.bulk(...scope, await body(BulkGoalsDto, { ids, action, rows }))).changed;
    const undo = (rows) => bulk(rows.map((row) => row.id), 'restore', rows);
    const sort = async (items, tips) => backlog.sort(...scope, await body(SortBacklogDto, { items, tips }));
    const tips = () => backlog.listTips(...scope);
    const row = (id) => repo('Task').findOneByOrFail({ id });
    const place = async (id) => (await row(id)).goalPlace;
    const next = async () =>
      (await goals.list(user.id, { projectId: project.id, place: 'next', stage: 'backlog' })).items.map((g) => g.title);
    const refused = (error) => error.getResponse().code === 'ERR-ARC-GOAL-05';
    const state = async () =>
      (await repo('Task').find({ order: { taskNumber: 'ASC' } })).map((t) =>
        [t.title, t.goalStage, t.goalPlace, t.goalSize, t.status].join());

    // Who added it.
    const [byAi] = await save({ title: 'From an agent', addedBy: 'ai' });
    assert.equal((await row(byAi.id)).addedBy, 'ai');
    await save({ id: byAi.id, addedBy: 'person', objective: 'x' });
    assert.equal((await row(byAi.id)).addedBy, 'ai');

    // Add five, undo (the web removes what it added).
    const added = await save(...['A', 'B', 'C', 'D', 'E'].map((title) => ({ title, place: 'new', stage: 'backlog' })));
    assert.equal(added.length, 5);
    assert.ok(added.every((g) => g.addedBy === 'person'));
    const [a, b, c, d, e] = added.map((g) => g.id);

    // Order.
    let changed = await bulk([a, b, c], { place: 'next' });
    assert.deepEqual(await next(), ['A', 'B', 'C']);
    assert.equal(changed.length, 3);
    assert.deepEqual([...sent].sort(), [a, b, c].sort());
    changed = await bulk([c], { before: a });
    assert.deepEqual([await next(), changed.length], [['C', 'A', 'B'], 1]);
    await undo(changed);
    assert.deepEqual(await next(), ['A', 'B', 'C']);
    await assert.rejects(bulk([a], { before: d }), refused);
    // No room between two neighbours: the list is numbered again.
    await repo('Task').update(a, { goalPosition: 1 });
    await repo('Task').update(b, { goalPosition: 1 + 1e-6 });
    changed = await bulk([c], { before: b });
    assert.deepEqual(await next(), ['A', 'C', 'B']);
    assert.deepEqual([(await row(a)).goalPosition, (await row(b)).goalPosition], [1, 3]);
    await undo(changed);

    // Two people move the same item: only the latest change can be undone, once.
    const first = await bulk([d], { place: 'later' });
    const second = await bulk([d], { place: 'dropped' });
    await assert.rejects(undo(first), refused);
    assert.equal(await place(d), 'dropped');
    await undo(second);
    assert.equal(await place(d), 'later');
    await assert.rejects(undo(second), refused);
    await assert.rejects(backlog.bulk(...scope, { ids: [uuid()], action: { place: 'later' } }), (x) => x.getResponse().code === 'ERR-ARC-GOAL-01');

    // The AI only suggests.
    const system = await goals.createSystem(...scope, { name: 'Web' });
    const feature = await goals.createSystem(...scope, { name: 'Login', parentId: system.id });
    const before = await state();
    const places = async () => (await repo('Task').find({ order: { taskNumber: 'ASC' } })).map((t) => [t.goalPlace, t.goalPosition]);
    const moved = await places();
    assert.deepEqual(
      await sort(
        [
          { goalId: d, featureId: feature.id, size: 'small', place: 'next', why: 'Quick' },
          { goalId: e, systemId: system.id, size: 'large', place: 'dropped', why: 'Old' },
        ],
        [{ kind: 'same', goalIds: [a, b], ask: 'Are these the same?', why: 'Same words' }],
      ),
      { suggested: 2, tips: 1 },
    );
    assert.deepEqual([await state(), await places()], [before, moved]);
    await sort([], [{ kind: 'same', goalIds: [b, a], ask: 'Are these the same?', why: 'Still' }]);
    assert.equal((await tips()).length, 1);
    await assert.rejects(sort([], [{ kind: 'split', goalIds: [a], ask: 'Split?', why: 'Big' }]), (x) => x.getResponse().code === 'ERR-ARC-REQ-01' || x.getStatus() === 400);

    // Accept all, then undo: the suggestions come back.
    changed = await bulk([d, e, a], 'accept');
    assert.equal(changed.length, 2);
    assert.deepEqual([(await row(d)).goalSize, (await row(d)).systemId, (await row(d)).featureId, await place(d), await place(e)],
      ['small', system.id, feature.id, 'next', 'dropped']);
    assert.equal((await row(d)).goalSuggestion, null);
    assert.equal((await next()).at(-1), 'D');
    await undo(changed);
    assert.deepEqual([(await row(d)).goalSize, (await row(d)).systemId, await place(d), await place(e)], [null, null, 'later', 'new']);
    assert.equal((await row(d)).goalSuggestion.why, 'Quick');

    // Plan: small with a finish line is ready, the others are discussed.
    await save({ id: a, size: 'small', lines: ['Works'] }, { id: b, size: 'small' }, { id: c, size: 'large', lines: ['Works'] });
    changed = await bulk([a, b, c], 'plan');
    assert.deepEqual([(await row(a)).goalStage, (await row(b)).goalStage, (await row(c)).goalStage], ['ready', 'discuss', 'discuss']);
    assert.equal((await backlog.nextGoal(project.id)).id, a);
    await undo(changed);
    assert.deepEqual([(await row(a)).goalStage, (await row(b)).goalStage, await next()], ['backlog', 'backlog', ['A', 'B', 'C']]);
    assert.equal(await backlog.nextGoal(project.id), null);

    // Join keeps both texts, and undo brings the second one back.
    await save({ id: b, objective: 'Text of B', lines: ['B works'] });
    let [tip] = await tips();
    assert.deepEqual(tip.goalIds, [b, a]);
    await backlog.leaveTip(...scope, tip.id);
    assert.equal((await tips()).length, 0);
    await sort([], [{ kind: 'same', goalIds: [a, b], ask: 'Are these the same?', why: 'Same words' }]);
    [tip] = await tips();
    changed = (await backlog.acceptTip(...scope, tip.id)).changed;
    assert.equal(await place(b), 'dropped');
    const comment = (await repo('TaskComment').findOneByOrFail({ taskId: a })).body;
    assert.ok(comment.includes('Text of B') && comment.includes('B works'));
    assert.equal((await row(b)).goalObjective, 'Text of B');
    assert.equal((await repo('GoalNote').findOneByOrFail({ taskId: b })).body.text, 'Joined into #pi-2.');
    await assert.rejects(backlog.acceptTip(...scope, tip.id), refused);
    await undo(changed);
    assert.deepEqual([await place(b), await repo('TaskComment').count(), await repo('GoalNote').count()], ['next', 0, 0]);
    assert.equal((await tips()).length, 1);
    await backlog.leaveTip(...scope, tip.id);

    const answer = async (kind, goalIds, parts) => {
      await sort([], [{ kind, goalIds, ask: 'Yes?', why: 'Because', parts }]);
      const open = (await tips()).find((t) => t.kind === kind);
      return (await backlog.acceptTip(...scope, open.id)).changed;
    };
    const start = await state();

    changed = await answer('done', [c]);
    assert.deepEqual([(await row(c)).goalStage, (await row(c)).status], ['done', 'done']);
    assert.ok((await repo('GoalLine').findBy({ taskId: c })).some((l) => l.done && l.proof.text === 'Already works, seen by the AI'));
    await undo(changed);
    assert.equal((await repo('GoalLine').countBy({ taskId: c })), 1);

    changed = await answer('split', [b], ['B one', 'B two']);
    assert.deepEqual(await next(), ['A', 'B one', 'B two', 'C']);
    assert.equal(await place(b), 'dropped');
    assert.equal((await repo('Task').findOneByOrFail({ title: 'B one' })).addedBy, 'ai');
    await undo(changed);
    assert.deepEqual(await next(), ['A', 'B', 'C']);

    changed = await answer('drop', [c]);
    assert.equal(await place(c), 'dropped');
    await undo(changed);

    changed = await answer('first', [c]);
    assert.deepEqual(await next(), ['C', 'A', 'B']);
    await undo(changed);
    assert.deepEqual([await next(), await state()], [['A', 'B', 'C'], start]);

    assert.match((await backlog.sortText(...scope)).text, /^\/goal Every new item of the Post Infinito backlog/);
    await assert.rejects(backlog.bulk(user.id, org.id, project.id, { ids: [a], action: 'restore' }), (x) => x.getStatus() === 400);
    console.log('backlog routes: ok');
  } finally {
    await db.destroy();
  }
}).catch((error) => {
  console.error(error);
  process.exit(1);
});
