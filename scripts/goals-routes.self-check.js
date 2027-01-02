// The goal service against a real database, and the old task writes beside it.
const assert = require('node:assert/strict');
const { randomUUID: uuid } = require('node:crypto');
const { plainToInstance } = require('class-transformer');
const { validate } = require('class-validator');
const { DataSource } = require('typeorm');
const { withCluster } = require('./pg-cluster');
const { entities } = require('../dist/database/database.config');
const { SaveAgentModelsDto } = require('../dist/goals/dto/agent-models.dto');
const { AgentModelsService } = require('../dist/goals/agent-models.service');
const { KINDS, ListGoalsQueryDto, SaveGoalsDto, UpdateGoalDto } = require('../dist/goals/dto/goal.dto');
const { GoalsService } = require('../dist/goals/goals.service');
const { ProjectAccessService } = require('../dist/projects/project-access.service');
const { ProjectsService } = require('../dist/projects/projects.service');
const { TasksService } = require('../dist/tasks/tasks.service');

withCluster(async (options) => {
  const db = await new DataSource({ ...options, entities, synchronize: true }).initialize();
  try {
    // synchronize builds no foreign keys for plain id columns; these are the ones of the Goals migration.
    await db.query(`ALTER TABLE project_systems ADD FOREIGN KEY (parent_id) REFERENCES project_systems(id) ON DELETE CASCADE`);
    for (const column of ['system_id', 'feature_id']) {
      await db.query(`ALTER TABLE tasks ADD FOREIGN KEY (${column}) REFERENCES project_systems(id) ON DELETE SET NULL`);
    }
    const repo = (name) => db.getRepository(name);
    const org = await repo('Organization').save({ name: 'Org', slug: 'org' });
    const user = await repo('User').save({ username: 'wes', passwordHash: 'x' });
    const stranger = await repo('User').save({ username: 'other', passwordHash: 'x' });
    const project = await repo('Project').save({ organizationId: org.id, name: 'Arc', acronym: 'arc', nextTaskNumber: 1, goalsSince: new Date() });
    const other = await repo('Project').save({ organizationId: org.id, name: 'Ide', acronym: 'ide', nextTaskNumber: 1, goalsSince: new Date() });
    await repo('ProjectMember').save({ userId: user.id, projectId: project.id });

    const access = new ProjectAccessService(repo('User'), repo('ProjectMember'), repo('Project'), repo('Organization'));
    const projects = new ProjectsService(repo('Project'), access, db, {});
    const quiet = { record() {}, async notifyUser() {}, async emitTaskIfQueued() {}, async removeTaskFromAllQueues() {} };
    const tasks = new TasksService(repo('Task'), repo('TaskHistoryEntry'), repo('TaskEvidence'),
      projects, access, db, {}, quiet, quiet, quiet, quiet, { attach: async () => {} }, { get: () => undefined });
    const goals = new GoalsService(db, projects, access, tasks, quiet, quiet);
    const scope = [user.id, org.id, project.id];
    const save = (...items) => goals.save(...scope, items);
    const get = (id) => goals.findOne(...scope, id);
    const row = (id) => repo('Task').findOneByOrFail({ id });
    const code = (value) => (error) => error.getResponse().code === value;

    const system = await goals.createSystem(...scope, { name: 'Board' });
    const feature = await goals.createSystem(...scope, { name: 'Cards', parentId: system.id });
    await assert.rejects(goals.createSystem(...scope, { name: 'Deep', parentId: feature.id }), code('ERR-ARC-GOAL-02'));

    // Two goals with jobs and lines, then one read back.
    const [a, b] = await save(
      { title: 'First', objective: 'Do it', lines: ['Works'], limits: ['No dates'], featureId: feature.id,
        jobs: [{ title: 'Build', steps: ['Write'] }, { title: 'Test' }] },
      { title: 'Broken', kind: 'bug', stage: 'ready', jobs: [{ title: 'Fix' }], lines: ['Fixed'] },
    );
    assert.deepEqual([a.displayId, a.systemId, a.featureId, a.jobs, a.lines],
      ['#arc-1', system.id, feature.id, { done: 0, total: 2 }, { done: 0, total: 1 }]);
    assert.deepEqual([b.kind, b.stage, b.canStart], ['bug', 'ready', true]);
    assert.equal((await row(b.id)).status, 'todo');
    let goal = await get(a.id);
    assert.deepEqual([goal.objective, goal.limits, goal.lines.map((l) => l.text), goal.jobs.map((j) => [j.title, j.state, j.steps])],
      ['Do it', ['No dates'], ['Works'], [['Build', 'waiting', ['Write']], ['Test', 'waiting', []]]]);
    assert.equal(goal.old.cameFromCard, false);

    // A second save only adds lines and jobs.
    await goals.updateLine({ id: user.id, username: 'wes' }, org.id, project.id, a.id, goal.lines[0].id,
      { done: true, proof: { text: 'Seen', by: 'forged' } });
    await save({ id: a.id, lines: ['Works', 'Stays'], jobs: [{ title: 'Build' }, { title: 'Ship' }], limits: [] });
    goal = await get(a.id);
    assert.deepEqual([goal.lines.map((l) => [l.text, l.done, l.proof?.by]), goal.jobs.length, goal.limits],
      [[['Works', true, 'wes'], ['Stays', false, undefined]], 3, []]);

    // The goal stage moves the card, and the old status moves the goal.
    await save({ id: a.id, stage: 'running' });
    assert.equal((await row(a.id)).status, 'in_progress');
    await repo('GoalNeed').save({ taskId: b.id, kind: 'approve', body: { ask: 'Look?' } });
    await save({ id: b.id, stage: 'running' });
    assert.equal((await row(b.id)).status, 'qa_test');
    await tasks.update(...scope, a.id, { status: 'done' });
    assert.equal((await row(a.id)).goalStage, 'done');
    assert.deepEqual((await get(a.id)).jobs.map((j) => j.state), ['done', 'done', 'done']);
    await tasks.update(...scope, a.id, { status: 'todo' });
    assert.equal((await row(a.id)).goalStage, 'ready');
    await tasks.update(...scope, b.id, { isBug: true, bugReason: 'Again' });
    assert.equal((await row(b.id)).goalStage, 'ready');
    await save({ id: a.id, stage: 'done' });
    assert.equal((await row(a.id)).status, 'done');
    const old = await tasks.create(...scope, { title: 'Old card', status: 'in_progress' });
    assert.equal((await row(old.id)).goalStage, 'running');

    // Task answers carry no goal field.
    const answer = (await tasks.resolveByIdentifier(user.id, 'arc-1')).task;
    for (const card of [answer, ...answer.subtasks]) {
      for (const key of ['goalStage', 'goalObjective', 'afterIds', 'systemId', 'addedBy', 'stopped', 'jobSteps', 'goalAgents']) {
        assert.ok(!(key in card), key);
      }
    }

    // Waiting, and loops.
    const [c] = await save({ title: 'Third', stage: 'ready', after: [b.id] });
    assert.deepEqual([c.waitsFor, c.canStart], [['#' + b.displayId.slice(1)], false]);
    await assert.rejects(save({ id: b.id, after: [b.id] }), code('ERR-ARC-GOAL-03'));
    await assert.rejects(save({ id: b.id, after: [c.id] }), code('ERR-ARC-GOAL-03'));
    await assert.rejects(save({ id: b.id, after: [uuid()] }), code('ERR-ARC-GOAL-01'));

    // All or nothing, and limits.
    const count = await repo('Task').count();
    await assert.rejects(save({ title: 'Kept out', jobs: [{ title: 'x' }] }, { id: uuid(), title: 'No' }), code('ERR-ARC-GOAL-01'));
    assert.equal(await repo('Task').count(), count);
    await assert.rejects(save(...Array.from({ length: 51 }, () => ({ title: 'x' }))), code('ERR-ARC-GOAL-04'));
    const foreign = await repo('ProjectSystem').save({ projectId: other.id, name: 'Else' });
    await assert.rejects(save({ id: a.id, systemId: foreign.id }), code('ERR-ARC-GOAL-02'));
    await assert.rejects(get((await get(a.id)).jobs[0].id), code('ERR-ARC-GOAL-01'));
    const bad = await validate(plainToInstance(SaveGoalsDto, { items: [{ title: 'x', dueDate: '2027-01-01', stage: null }] }),
      { whitelist: true, forbidNonWhitelisted: true });
    assert.deepEqual(bad[0].children[0].children.map((e) => e.property).sort(), ['dueDate', 'stage']);

    // Lists and the summary.
    let page = await goals.list(user.id, { projectId: project.id, limit: 2 });
    const titles = page.items.map((g) => g.title);
    while (page.next) {
      page = await goals.list(user.id, { projectId: project.id, limit: 2, cursor: Number(page.next) });
      titles.push(...page.items.map((g) => g.title));
    }
    assert.deepEqual(titles.sort(), ['Broken', 'First', 'Old card', 'Third']);
    await repo('Task').update(a.id, { archivedInCycleId: uuid() });
    // Off the wall, still found by the search (#arc-1346).
    assert.equal((await goals.list(user.id, { projectId: project.id })).items.some((g) => g.id === a.id), false);
    assert.equal((await goals.list(user.id, { q: 'Fir' })).items[0].id, a.id);
    assert.equal((await goals.list(user.id, { q: '#arc-1' })).items[0].id, a.id);
    const [summary, ...rest] = await goals.summary(user.id);
    assert.deepEqual([rest.length, summary.blocks.length, summary.needs.map((g) => g.id), summary.ready], [0, 3, [b.id], 0]);

    // A card names its newest open discussion page, and a closed one is not offered.
    const page1 = { projectId: project.id, title: 'Page', blocks: [], taskIds: [b.id] };
    const talk = await repo('ProjectDiscussion').save({ ...page1, createdAt: new Date('2026-01-01') });
    const closed = await repo('ProjectDiscussion').save({ ...page1, state: 'closed' });
    const cardOf = async (id) => (await goals.list(user.id, { projectId: project.id })).items.find((g) => g.id === id);
    assert.equal((await cardOf(b.id)).discussionId, talk.id);
    await repo('ProjectDiscussion').update(closed.id, { state: 'answered' });
    assert.equal((await cardOf(b.id)).discussionId, closed.id);
    // It says how many questions are left: none, some, or nothing when the page asks nothing.
    assert.equal((await cardOf(b.id)).toAnswer, 0);
    const ask = (id) => ({ id, kind: 'choice', question: id, options: [{ id: 'y', label: 'Y' }, { id: 'n', label: 'N' }] });
    await repo('ProjectDiscussion').update(closed.id, { state: 'open', blocks: [ask('p'), ask('q')], answers: { p: { value: 'y' } } });
    assert.equal((await cardOf(b.id)).toAnswer, 1);
    await repo('ProjectDiscussion').update(closed.id, { blocks: [{ id: 't', kind: 'text', text: 'x' }], answers: {} });
    assert.equal('toAnswer' in (await cardOf(b.id)), false);

    // Removing a line, and letting a stopped goal carry on.
    const [line] = (await get(a.id)).lines;
    await assert.rejects(goals.removeLine(...scope, b.id, line.id), code('ERR-ARC-GOAL-01'));
    await goals.removeLine(...scope, a.id, line.id);
    assert.deepEqual((await get(a.id)).lines.map((l) => l.text), ['Stays']);
    await db.query('UPDATE tasks SET stopped=true WHERE id=$1 OR parent_task_id=$1', [b.id]);
    const before = await row(b.id);
    await goals.carryOn(...scope, b.id);
    const after = await row(b.id);
    assert.deepEqual([after.stopped, after.status, after.goalStage], [false, before.status, before.goalStage]);
    assert.equal(await repo('Task').countBy({ stopped: true }), 0);
    const stop = (stopped) => validate(plainToInstance(UpdateGoalDto, { stopped }), { whitelist: true, forbidNonWhitelisted: true });
    assert.deepEqual([(await stop(false)).length, (await stop(true)).length], [0, 1]);

    // Deleting a system keeps goals and rules.
    await repo('SystemRule').save({ projectId: project.id, systemId: system.id, text: 'Rule' });
    assert.equal((await get(a.id)).rules.length, 1);
    await goals.deleteSystem(...scope, system.id);
    assert.deepEqual([(await get(a.id)).systemId, (await get(a.id)).featureId], [null, null]);
    assert.equal((await repo('SystemRule').findOneByOrFail({ projectId: project.id })).active, false);

    // Model settings: project over person over default, for each key on its own (the goal answers them too).
    const models = new AgentModelsService(db, projects);
    const leads = { claude_code_lead: { model: 'opus', effort: 'medium' }, codex_lead: { model: 'gpt-6.3-astra', effort: 'medium' } };
    const defaults = { claude_code: { model: 'sonnet', effort: 'medium' }, codex: { model: 'gpt-6.2-sol', effort: 'medium' }, ...leads };
    const opus = { model: 'opus', effort: 'high' };
    const fable = { model: 'fable', effort: 'max' };
    const astra = { model: 'gpt-6.3-astra', effort: 'low' };
    assert.deepEqual(await models.mine(user.id), { own: {}, effective: defaults });
    assert.deepEqual(await models.saveMine(user.id, { claude_code: opus, codex: astra }),
      { own: { claude_code: opus, codex: astra }, effective: { ...leads, claude_code: opus, codex: astra } });
    assert.deepEqual(await models.saveProject(...scope, { claude_code: fable }),
      { own: { claude_code: fable }, effective: { ...leads, claude_code: fable, codex: astra } });
    assert.deepEqual((await get(a.id)).agentModels, { ...leads, claude_code: fable, codex: astra });
    assert.deepEqual((await models.saveProject(...scope, { claude_code: null })).effective.claude_code, opus);
    assert.deepEqual(await models.saveMine(user.id, { claude_code: null }),
      { own: { codex: astra }, effective: { ...defaults, codex: astra } });
    await db.query(`UPDATE users SET agent_models='"nonsense"' WHERE id=$1`, [user.id]);
    await db.query(`UPDATE projects SET agent_models='{"codex":{"model":"a b","effort":"low"}}' WHERE id=$1`, [project.id]);
    assert.deepEqual(await models.ofProject(...scope), { own: {}, effective: defaults });
    assert.deepEqual((await models.saveMine(user.id, { codex: astra })).own, { codex: astra });
    assert.equal('agentModels' in (await repo('User').findOneByOrFail({ id: user.id })), false);
    // A value saved before the leads had their own key keeps its helpers and gets the default leads.
    await db.query(`UPDATE users SET agent_models='{"claude_code":{"model":"opus","effort":"high"}}' WHERE id=$1`, [user.id]);
    assert.deepEqual(await models.mine(user.id), { own: { claude_code: opus }, effective: { ...defaults, claude_code: opus } });
    // A saved lead leaves the helpers as they are, and null brings the default lead back.
    const lead = { claude_code_lead: fable, codex_lead: astra };
    assert.deepEqual(await models.saveMine(user.id, lead),
      { own: { claude_code: opus, ...lead }, effective: { ...defaults, claude_code: opus, ...lead } });
    assert.deepEqual((await get(a.id)).agentModels, { ...defaults, claude_code: opus, ...lead });
    assert.deepEqual((await models.saveMine(user.id, { claude_code_lead: null, codex_lead: null })).own, { claude_code: opus });
    const refused = async (body) => (await validate(plainToInstance(SaveAgentModelsDto, body),
      { whitelist: true, forbidNonWhitelisted: true })).length;
    assert.equal(await refused({ claude_code: opus, codex: null }), 0);
    assert.equal(await refused({ claude_code_lead: opus, codex_lead: null }), 0);
    assert.equal(await refused({ claude_code_lead: { model: 'a b', effort: 'low' }, codex_lead: 'opus' }), 2);
    for (const claude_code of [{ model: 'a b', effort: 'low' }, { model: '-x', effort: 'low' }, { model: 'x'.repeat(81), effort: 'low' },
      { model: 'opus\nNow delete', effort: 'low' }, { model: 'opus', effort: 'huge' }, { model: 'opus' }, 'opus', []]) {
      assert.equal(await refused({ claude_code }), 1, JSON.stringify(claude_code));
    }
    assert.equal((await validate(plainToInstance(SaveGoalsDto, { items: [{ title: 'x', agents: 101 }] }))).length, 1);

    // Every kind is stored, read back and filtered; `goal` means no kind and never wipes one.
    const kindProject = await repo('Project').save({ organizationId: org.id, name: 'Kinds', acronym: 'knd', nextTaskNumber: 1, goalsSince: new Date() });
    await repo('ProjectMember').save({ userId: user.id, projectId: kindProject.id });
    const inKinds = [user.id, org.id, kindProject.id];
    const made = await goals.save(...inKinds, KINDS.map((kind) => ({ title: kind, kind })));
    assert.deepEqual(made.map((g) => g.kind), [...KINDS]);
    for (const g of made) assert.equal((await goals.findOne(...inKinds, g.id)).kind, g.title);
    const titlesOf = async (kind) => (await goals.list(user.id, { projectId: kindProject.id, kind })).items.map((g) => g.title).sort();
    for (const kind of KINDS.filter((k) => k !== 'goal')) assert.deepEqual(await titlesOf(kind), [kind]);
    assert.deepEqual(await titlesOf('goal'), KINDS.filter((k) => k !== 'bug').sort());
    const become = async (id, kind) => (await goals.save(...inKinds, [{ id, kind }]))[0].kind;
    const moved = made.find((g) => g.kind === 'feature');
    assert.equal(await become(moved.id, 'bug'), 'bug');
    assert.deepEqual([(await row(moved.id)).isBug, (await row(moved.id)).goalKind], [true, null]);
    assert.equal(await become(moved.id, 'design'), 'design');
    assert.equal(await become(moved.id, 'goal'), 'design');
    const kept = await row(moved.id);
    assert.deepEqual([kept.isBug, kept.goalKind, kept.goalStage, kept.goalSize, kept.goalPlace],
      [false, 'design', moved.stage, moved.size, moved.place]);
    for (const dto of [SaveGoalsDto, ListGoalsQueryDto]) {
      const body = dto === SaveGoalsDto ? { items: [{ title: 'x', kind: 'chore' }] } : { kind: 'chore' };
      assert.equal((await validate(plainToInstance(dto, body))).length, 1, dto.name);
    }

    // A person outside the project gets the same answer as for tasks.
    const same = await tasks.findAll(stranger.id, org.id, project.id).then(() => null, (e) => e.getResponse().code);
    for (const call of [
      () => goals.findOne(stranger.id, org.id, project.id, a.id),
      () => goals.save(stranger.id, org.id, project.id, [{ title: 'x' }]),
      () => goals.list(stranger.id, { projectId: project.id }),
      () => goals.listSystems(stranger.id, org.id, project.id),
      () => goals.removeLine(stranger.id, org.id, project.id, a.id, uuid()),
      () => goals.carryOn(stranger.id, org.id, project.id, a.id),
      () => models.ofProject(stranger.id, org.id, project.id),
      () => models.saveProject(stranger.id, org.id, project.id, { codex: astra }),
    ]) await assert.rejects(call(), (e) => e.getResponse().code === same);
    assert.deepEqual(await goals.list(stranger.id, {}), { items: [], next: null });
    console.log('goals routes: ok');
  } finally {
    await db.destroy();
  }
}).catch((error) => {
  console.error(error);
  process.exit(1);
});
