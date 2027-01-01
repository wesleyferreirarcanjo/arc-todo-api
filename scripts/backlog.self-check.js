// The backlog routes against a real database: the Goals and GoalTips rows, Undo and the AI's limits.
const assert = require('node:assert/strict');
const { randomUUID: uuid } = require('node:crypto');
const { plainToInstance } = require('class-transformer');
const { validate } = require('class-validator');
const { DataSource, In } = require('typeorm');
const { withCluster } = require('./pg-cluster');
const { entities } = require('../dist/database/database.config');
const { BacklogService } = require('../dist/goals/backlog.service');
const { BulkGoalsDto, SortBacklogDto } = require('../dist/goals/dto/backlog.dto');
const { SaveGoalsDto } = require('../dist/goals/dto/goal.dto');
const { GoalsService } = require('../dist/goals/goals.service');
const { GoalTips1790902150000 } = require('../dist/migrations/1790902150000-GoalTips');
const { GoalGroups1790902164000 } = require('../dist/migrations/1790902164000-GoalGroups');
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
    const groups = new GoalGroups1790902164000();
    await groups.up(db.createQueryRunner());
    await groups.down(db.createQueryRunner());
    await groups.up(db.createQueryRunner());

    const repo = (name) => db.getRepository(name);
    const org = await repo('Organization').save({ name: 'Org', slug: 'org' });
    const user = await repo('User').save({ username: 'wes', passwordHash: 'x' });
    const project = await repo('Project').save({ organizationId: org.id, name: 'Post Infinito', acronym: 'pi', nextTaskNumber: 1, goalsSince: new Date() });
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
    await undo(changed);
    assert.deepEqual([(await row(a)).goalStage, (await row(b)).goalStage, await next()], ['backlog', 'backlog', ['A', 'B', 'C']]);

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

    // Cards grouped into one module.
    const changedSince = (error) => error.getResponse().code === 'ERR-ARC-GOAL-05';
    /** Every card and finish line as stored, without the time of the last write. */
    const stored = async () => [
      await db.query(`SELECT (to_jsonb(t) - 'updated_at')::text AS row FROM tasks t ORDER BY id`),
      await db.query(`SELECT to_jsonb(l)::text AS row FROM goal_lines l ORDER BY id`),
    ];
    const add = async (title, more = {}) => (await save({ title, stage: 'backlog', place: 'next', ...more }))[0].id;
    const jobsOf = (id) => repo('Task').find({ where: { parentTaskId: id }, order: { taskNumber: 'ASC' } });
    const linesOf = async (id) =>
      (await repo('GoalLine').find({ where: { taskId: id }, order: { position: 'ASC' } })).map((l) => l.text);
    const after = async (id) => [...(await row(id)).afterIds].sort();
    const sorted = (...ids) => ids.sort();
    const group = async (goalIds, parts) => {
      await sort([], [{ kind: 'group', goalIds, ask: 'One module?', why: 'Same feature', parts }]);
      return (await tips()).find((t) => t.kind === 'group' && t.goalIds.join() === goalIds.join());
    };
    const accept = async (tip) => (await backlog.acceptTip(...scope, tip.id)).changed;
    const refusedUndo = async (rows) => {
      const now = await stored();
      await assert.rejects(undo(rows), changedSince);
      assert.deepEqual(await stored(), now);
    };

    const m = await add('Module', { lines: ['M works'] });
    const p = await add('Part P', { objective: 'What P is for', lines: ['P works', 'P is fast'], jobs: [{ title: 'P api' }, { title: 'P web' }] });
    const q = await add('Part Q', { lines: ['Q works'], after: [p], size: 'small' });
    await save({ id: q, stage: 'ready' });
    // x waits for Q and the module waits for x: a circle once Q is a step of the module.
    const x = await add('Outside x', { after: [q] });
    const free = await add('Outside free');
    await save({ id: m, after: [x, free], jobs: [{ title: 'M own' }] });
    const waiter = await add('Outside waiter', { after: [p, q, free] });
    await repo('TaskComment').save({ taskId: p, body: 'keep me', createdById: user.id });
    await repo('GoalNote').save({ taskId: p, kind: 'reply', agent: null, body: { text: 'keep me too' } });
    const [pApi, pWeb] = (await jobsOf(p)).map((t) => t.id);
    const [mOwn] = (await jobsOf(m)).map((t) => t.id);
    await repo('Task').update(pWeb, { afterIds: [pApi] });
    const numbers = async () => (await repo('Task').findBy({ id: In([m, p, q]) })).map((t) => t.taskNumber).sort();

    await assert.rejects(group([m]), (e) => e.getStatus() === 400);
    await assert.rejects(group([m, p], ['One', 'Two']), (e) => e.getStatus() === 400);
    await assert.rejects(group([m, uuid()]), (e) => e.getResponse().code === 'ERR-ARC-GOAL-01');

    let kept = await stored();
    const had = await numbers();
    tip = await group([m, p, q]);
    assert.ok(tip, 'a ready card is listed too');
    sent.length = 0;
    changed = await accept(tip);
    assert.deepEqual((await jobsOf(m)).map((t) => t.id).sort(), sorted(mOwn, p, q, pApi, pWeb));
    assert.deepEqual(await numbers(), had);
    assert.deepEqual([(await row(m)).parentTaskId, (await row(m)).goalStage, (await row(m)).goalPlace], [null, 'backlog', 'next']);
    assert.deepEqual([(await row(q)).goalStage, (await row(q)).status], ['backlog', 'todo']);
    // P waits for its own jobs, Q for P: the order inside the group is step order.
    assert.deepEqual(await after(p), sorted(pApi, pWeb));
    assert.deepEqual([await after(q), await after(pApi), await after(pWeb)], [[p], [], [pApi]]);
    // The module waited for Q through x: its own job still does.
    assert.deepEqual(await after(mOwn), [q]);
    assert.deepEqual(await after(m), [free], 'the wait on x would be a circle');
    assert.deepEqual([await after(x), await after(waiter)], [[m], sorted(m, free)]);
    assert.deepEqual(await linesOf(m), ['M works', 'P works', 'P is fast', 'Q works']);
    assert.deepEqual([await repo('TaskComment').countBy({ taskId: p }), await repo('GoalNote').countBy({ taskId: p })], [1, 1]);
    for (const id of [m, p, q, x, waiter]) assert.ok(sent.includes(id), 'the board hears of every card, also of one that is a step now');
    // The card's own texts are read on its step.
    const steps = (await goals.findOne(...scope, m)).jobs;
    const { card } = steps.find((job) => job.id === p);
    assert.deepEqual([card.objective, card.hasComments, card.hasEvidence], ['What P is for', true, false]);
    assert.equal(steps.find((job) => job.id === pApi).card, undefined);
    assert.equal((await goals.findOne(...scope, m)).notes.length, 1, 'the notes of a grouped card are read on the module');
    assert.equal((await tips()).filter((t) => t.kind === 'group').length, 0);

    // Rows the browser sends back are checked.
    const forged = async (edit) => {
      const rows = JSON.parse(JSON.stringify(changed));
      await refusedUndo(edit(rows) ?? rows);
    };
    const of = (rows, id) => rows.find((r) => r.id === id);
    await forged((rows) => rows.filter((r) => r.id !== pApi));
    await forged((rows) => void (of(rows, p).parentTaskId = waiter));
    await forged((rows) => void (of(rows, p).parentTaskId = uuid()));
    await forged((rows) => void (of(rows, p).stage = 'done'));
    await forged((rows) => void (of(rows, waiter).afterIds = []));
    await forged((rows) => void (of(rows, m).group.lines[0].taskId = waiter));
    await forged((rows) => void (of(rows, m).group.lines[0].id = uuid()));
    await forged((rows) => void of(rows, m).group.lines.pop());
    await forged((rows) => void delete of(rows, m).group);
    await forged((rows) => rows.map(({ group, parentTaskId, afterIds, ...r }) => r));

    // The module changed, or a step was taken: no Undo.
    const [mLine] = await repo('GoalLine').find({ where: { taskId: m }, order: { position: 'ASC' } });
    await repo('GoalLine').update(mLine.id, { done: true });
    await refusedUndo(changed);
    await repo('GoalLine').update(mLine.id, { done: false });
    const extra = await repo('GoalLine').save({ taskId: m, position: 9, text: 'Added later' });
    await refusedUndo(changed);
    await repo('GoalLine').delete(extra.id);
    // Taking a job writes with plain SQL and leaves updated_at alone.
    await db.query(`UPDATE tasks SET held_by_run_id=$2, held_until=now() + interval '1 hour', goal_stage='running' WHERE id=$1`, [pApi, uuid()]);
    await refusedUndo(changed);
    await db.query(`UPDATE tasks SET held_by_run_id=NULL, held_until=NULL, goal_stage='backlog' WHERE id=$1`, [pApi]);

    await undo(changed);
    assert.deepEqual(await stored(), kept);
    assert.equal((await tips()).filter((t) => t.kind === 'group').length, 1);
    await backlog.leaveTip(...scope, tip.id);

    // A new module named by the tip takes the place of the first card.
    kept = await stored();
    tip = await group([q, p], ['Whole feature']);
    changed = await accept(tip);
    const made = await repo('Task').findOneByOrFail({ title: 'Whole feature' });
    assert.deepEqual([made.parentTaskId, made.goalStage, made.goalPlace, made.addedBy, made.status], [null, 'backlog', 'next', 'ai', 'todo']);
    assert.deepEqual((await jobsOf(made.id)).map((t) => t.id).sort(), sorted(p, q, pApi, pWeb));
    assert.deepEqual(await linesOf(made.id), ['Q works', 'P works', 'P is fast']);
    assert.deepEqual([await after(x), await after(waiter), await after(m)], [[made.id], sorted(made.id, free), sorted(x, free)]);
    // Q waited for P, and so do P's jobs' successors.
    assert.deepEqual(await after(q), [p]);
    // Anything added to the new module keeps it.
    const mine = await repo('TaskComment').save({ taskId: made.id, body: 'mine', createdById: user.id });
    await refusedUndo(changed);
    await repo('TaskComment').delete(mine.id);
    const late = await add('Waits for the module', { after: [made.id] });
    await refusedUndo(changed);
    await repo('Task').delete(late);
    await undo(changed);
    assert.deepEqual(await stored(), kept);

    // One card is enough for a new module.
    changed = await accept(await group([free], ['Around one']));
    await undo(changed);
    assert.deepEqual(await stored(), kept);
    await db.query('DELETE FROM goal_tips WHERE kind = $1', ['group']);

    // A card that no longer fits: not listed, and nothing changes on accept.
    tip = await group([m, p, q]);
    const unfit = [
      [() => repo('Task').update(q, { goalStage: 'running' }), () => repo('Task').update(q, { goalStage: 'ready' })],
      [() => repo('Task').update(q, { goalStage: 'done' }), () => repo('Task').update(q, { goalStage: 'ready' })],
      [() => repo('Task').update(p, { goalPlace: 'dropped' }), () => repo('Task').update(p, { goalPlace: 'next' })],
      [() => repo('Task').update(p, { stopped: true }), () => repo('Task').update(p, { stopped: false })],
      [() => repo('Task').update(pApi, { stopped: true }), () => repo('Task').update(pApi, { stopped: false })],
      [() => repo('Task').update(pApi, { heldUntil: new Date(Date.now() + 60000) }), () => repo('Task').update(pApi, { heldUntil: null })],
      [() => repo('GoalNeed').save({ taskId: p, kind: 'decide', body: { question: '?' } }), () => repo('GoalNeed').delete({ taskId: p })],
      [() => repo('Task').update(mOwn, { parentTaskId: pApi }), () => repo('Task').update(mOwn, { parentTaskId: m })],
    ];
    for (const [spoil, mend] of unfit) {
      await spoil();
      const now = await stored();
      assert.equal((await tips()).filter((t) => t.kind === 'group').length, 0);
      await assert.rejects(accept(tip), changedSince);
      await assert.rejects(sort([], [{ kind: 'group', goalIds: [m, p, q], ask: '?', why: '.' }]), changedSince);
      assert.deepEqual(await stored(), now);
      await mend();
    }
    assert.equal((await tips()).filter((t) => t.kind === 'group').length, 1);
    await backlog.leaveTip(...scope, tip.id);

    assert.match((await backlog.sortText(...scope)).text, /^\/arc-todo-goals sort the backlog of Post Infinito\n/);
    await assert.rejects(backlog.bulk(user.id, org.id, project.id, { ids: [a], action: 'restore' }), (x) => x.getStatus() === 400);
    console.log('backlog routes: ok');
  } finally {
    await db.destroy();
  }
}).catch((error) => {
  console.error(error);
  process.exit(1);
});
