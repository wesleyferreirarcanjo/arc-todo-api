// Batches: taken once, queued on the page, and no two goals on the same files, against a real database.
const assert = require('node:assert/strict');
const { plainToInstance } = require('class-transformer');
const { validate } = require('class-validator');
const { DataSource } = require('typeorm');
const { withCluster } = require('./pg-cluster');
const { entities } = require('../dist/database/database.config');
const { AgentRunsEventsService } = require('../dist/agent-runs/agent-runs-events.service');
const { GoalBatches1790902151000 } = require('../dist/migrations/1790902151000-GoalBatches');
const { GoalModules1790902163000 } = require('../dist/migrations/1790902163000-GoalModules');
const { CreateBatchDto, StartGoalsDto } = require('../dist/goals/dto/goal-batch.dto');
const { GoalBatchesService } = require('../dist/goals/goal-batches.service');
const { NeedsService } = require('../dist/goals/needs.service');
const { GoalJobsService } = require('../dist/goals/goal-jobs.service');
const { GoalsEventsService } = require('../dist/goals/goals-events.service');
const { GoalsService } = require('../dist/goals/goals.service');
const { ControlService } = require('../dist/control/control.service');
const { MachineGoalsController } = require('../dist/control/machine-goals.controller');
const { hashMachineToken } = require('../dist/control/machine-token.util');
const { ProjectAccessService } = require('../dist/projects/project-access.service');
const { ProjectsService } = require('../dist/projects/projects.service');
const { TasksService } = require('../dist/tasks/tasks.service');

withCluster(async (options) => {
  const db = await new DataSource({ ...options, entities, synchronize: true }).initialize();
  try {
    const migration = new GoalBatches1790902151000();
    const runner = db.createQueryRunner();
    await runner.query('DROP TABLE goal_batches');
    await migration.up(runner);
    await migration.down(runner);
    await migration.up(runner);
    const modules = new GoalModules1790902163000();
    for (const sql of ['ALTER TABLE tasks DROP goal_agents', 'ALTER TABLE users DROP agent_models',
      'ALTER TABLE projects DROP agent_models']) await runner.query(sql);
    await modules.up(runner);
    await modules.down(runner);
    await modules.up(runner);
    await runner.release();

    const repo = (name) => db.getRepository(name);
    const org = await repo('Organization').save({ name: 'Org', slug: 'org' });
    const user = await repo('User').save({ username: 'wes', passwordHash: 'x' });
    const stranger = await repo('User').save({ username: 'other', passwordHash: 'x' });
    const newProject = async (acronym) => {
      const row = await repo('Project').save({ organizationId: org.id, name: acronym.toUpperCase(), acronym, nextTaskNumber: 1, goalsSince: new Date() });
      await repo('ProjectMember').save({ userId: user.id, projectId: row.id });
      return row;
    };
    const project = await newProject('arc');
    const second = await newProject('pos');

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
    const seen = [];
    events.events$.subscribe((event) => seen.push(event.goalId));

    const me = { id: user.id, username: 'wes' };
    const scope = [org.id, project.id];
    const save = async (item, where = scope) => (await goals.save(user.id, ...where, [item]))[0];
    const card = async (goal) => (await goals.cards([await repo('Task').findOneByOrFail({ id: goal.id })], [project]))[0];
    const code = (value) => (error) => error.getResponse().code === value;
    const who = (agent = 'Claude Code', session = 's1') => ({ mcp_session_id: session, agent_name: agent });
    const create = (list, more = {}) =>
      batches.create(user.id, ...scope, { goal_ids: list.map((goal) => goal.id), tool: 'claude_code', ...more });

    const first = await save({ title: 'Repeat posts every week', stage: 'ready', touches: ['api'], lines: ['Posts repeat'], agents: 60 });
    const upload = await save({ title: 'Faster upload', stage: 'ready', touches: ['web'] });
    const after = await save({ title: 'Then this', stage: 'ready', after: [first.id] });
    const idea = await save({ title: 'Only an idea', stage: 'backlog' });
    const elsewhere = await save({ title: 'Other project', stage: 'ready' }, [org.id, second.id]);

    const dto = plainToInstance(CreateBatchDto, { goal_ids: [first.id], tool: 'vim' });
    assert.deepEqual((await validate(dto)).map((error) => error.property).sort(), ['tool']);
    assert.equal((await validate(plainToInstance(CreateBatchDto, { goal_ids: [first.id], tool: 'codex', agents: 3 }),
      { whitelist: true, forbidNonWhitelisted: true })).length, 0);
    assert.equal((await validate(plainToInstance(StartGoalsDto, who()))).length, 0);

    await assert.rejects(create([first, idea]), code('ERR-ARC-BATCH-02'));
    await assert.rejects(create([first, elsewhere]), code('ERR-ARC-BATCH-03'));

    const made = await create([first, upload, after]);
    assert.ok(made.text.startsWith('/arc-todo-goals execute batch '));
    assert.ok(made.text.includes(`start_goals(batch_id="${made.id}")`));
    assert.deepEqual(made.waiting, [{ displayId: after.displayId, for: [first.displayId] }]);
    assert.equal((await card(first)).queued, undefined);
    await assert.rejects(batches.findOne(stranger.id, ...scope, made.id));
    await assert.rejects(batches.take({ id: stranger.id, username: 'other' }, made.id, who()));
    await assert.rejects(batches.take(me, made.id, { ...who(), project_id: second.id }), code('ERR-ARC-BATCH-03'));

    // Taken once, even when two agents paste the text together.
    seen.length = 0;
    const both = await Promise.all([batches.take(me, made.id, who()), batches.take(me, made.id, who('Codex', 's2'))]);
    const won = both.find((answer) => !answer.none);
    const lost = both.find((answer) => answer.none);
    assert.equal(lost.none, 'taken');
    assert.match(lost.holder, /^(Claude Code|Codex) \(wes\)$/);
    assert.deepEqual(won.goals.map((goal) => goal.number), [first, upload, after].map((goal) => goal.displayId));
    assert.deepEqual(won.goals[0].lines, ['Posts repeat']);
    // Sixty for the first goal and one for each goal without a number, past the old limit of ten.
    assert.equal(won.agents, 62);
    assert.equal((await batches.findOne(user.id, ...scope, made.id)).agents, 62);
    assert.deepEqual(won.agentModels.claude_code, { model: 'sonnet', effort: 'medium' });
    assert.deepEqual(won.agentModels.claude_code_lead, { model: 'opus', effort: 'medium' });
    assert.ok(made.text.includes('Run as many helpers side by side as the steps allow.'));
    assert.deepEqual(won.now, [[first.displayId], [upload.displayId]]);
    assert.deepEqual(won.later, [{ goal: after.displayId, waitsFor: [first.displayId] }]);
    assert.ok([first, upload, after].every((goal) => seen.includes(goal.id)));
    assert.ok((await batches.findOne(user.id, ...scope, made.id)).takenAt);

    // Queued for the page, and running only when a job is taken.
    assert.deepEqual([(await card(first)).stage, (await card(first)).queued], ['ready', true]);
    const take = (goal, label) => jobs.take(me, ...scope, goal.id, { ...who(), agent_label: label });
    const held = await take(first, 'a');
    assert.ok(held.job);
    assert.deepEqual([(await card(first)).stage, (await card(first)).queued], ['running', undefined]);

    // A goal on the same files is not handed out while the first is held.
    const sameFiles = await save({ title: 'Also the api', stage: 'ready', touches: ['api', 'db'] });
    const refused = await take(sameFiles, 'b');
    assert.equal(refused.none, 'touches');
    assert.ok(refused.holder.includes('(a)'));
    assert.ok((await take(upload, 'c')).job);

    // Nothing named: the next ready goal in the person's order that can start.
    const next = await batches.start(me, ...scope, who('Codex', 's3'));
    assert.deepEqual(next.goals.map((goal) => goal.number), [sameFiles.displayId]);
    const byName = await batches.start(me, ...scope, { ...who(), goal_ids: [after.id] });
    assert.deepEqual(byName.later, [{ goal: after.displayId, waitsFor: [first.displayId] }]);
    await assert.rejects(batches.start(me, ...scope, { ...who(), goal_ids: [idea.id] }), code('ERR-ARC-BATCH-02'));
    assert.deepEqual(await batches.start(me, ...scope, { ...who(), kind: 'bug' }), { none: 'nothing_ready' });
    const drawn = await save({ title: 'New look', kind: 'design', stage: 'ready' });
    assert.deepEqual((await batches.start(me, ...scope, { ...who(), kind: 'design' })).goals.map((goal) => goal.number), [drawn.displayId]);
    assert.deepEqual(await batches.start(me, ...scope, { ...who(), kind: 'upkeep' }), { none: 'nothing_ready' });

    // A goal waiting for its second check gets a text that starts the check.
    await jobs.report(me, ...scope, first.id, {
      job_id: held.job.id, run_id: held.run_id, state: 'done', reason: 'no line', commit: 'abc',
    });
    assert.equal((await card(first)).reason, 'Waiting for a second check');
    const single = await create([first]);
    assert.ok(single.text.includes(`take_job(goal_id="${first.displayId}", check=true)`));
    const check = await batches.start(me, ...scope, { ...who('Codex', 's4'), goal_ids: [first.id] });
    assert.equal(check.goals[0].check, true);
    assert.ok(check.goals[0].check_text.startsWith('$arc-todo-goals check #'));
    assert.deepEqual(check.now, [[first.displayId]]);

    // A PC that works on goals by itself: only its owner's allowed projects, and asking changes nothing.
    const control = new ControlService(null, null, null, repo('Machine'), repo('MachineConnectSession'),
      repo('ControlSession'), repo('ControlToolCall'), repo('TokenUsage'), db);
    const pc = new MachineGoalsController(control, batches);
    const link = (token, more = {}) => repo('Machine').save({ ownerUserId: user.id, name: 'PC', kind: 'windows', tokenHash: hashMachineToken(token), ...more });
    await link('amt_pc');
    await link('amt_gone', { revokedAt: new Date() });
    await link('amt_browser', { kind: 'browser' });
    await link('amt_stranger', { ownerUserId: stranger.id });
    const ask = (body, token = 'amt_pc') => pc.start(`Bearer ${token}`, { tool: 'codex', ...body });
    for (const auth of [undefined, 'Bearer x', 'Bearer amt_wrong', 'Bearer amt_gone', 'Bearer amt_browser']) {
      await assert.rejects(pc.start(auth, { projects: ['pos'], tool: 'codex' }), code('ERR-ARC-CTRL-02'));
      await assert.rejects(pc.state(auth, { goal_id: elsewhere.id }), code('ERR-ARC-CTRL-02'));
    }
    const nothing = { none: 'nothing_ready' };
    const found = await ask({ projects: ['nope', 'POS'] });
    assert.deepEqual(found.goal, { id: elsewhere.id, number: elsewhere.displayId, title: 'Other project', project: 'pos' });
    assert.ok(found.text.startsWith('$arc-todo-goals execute #') && found.text.includes(`get_goal(goal_id="${elsewhere.displayId}")`));
    assert.deepEqual(await ask({ projects: ['pos'] }), found);
    assert.deepEqual(await pc.state('Bearer amt_pc', { goal_id: elsewhere.id }), { stage: 'ready', stopped: false, needsYou: false, check: false });
    assert.deepEqual(await ask({ projects: ['arc'], goal_id: elsewhere.id }), nothing);
    assert.deepEqual(await ask({ projects: ['pos'] }, 'amt_stranger'), nothing);
    await assert.rejects(pc.state('Bearer amt_stranger', { goal_id: elsewhere.id }));
    const waits = await save({ title: 'Waits', stage: 'ready', after: [elsewhere.id] }, [org.id, second.id]);
    assert.deepEqual(await ask({ projects: ['pos'], goal_id: waits.id }), nothing);
    const asking = await save({ title: 'Asks', stage: 'ready' }, [org.id, second.id]);
    await needs.open(asking.id, 'decide', { question: 'Which?', why: 'Both work.', options: [{ id: 'a', label: 'A', good: 'x', bad: 'y' }, { id: 'b', label: 'B', good: 'x', bad: 'y' }], recommended: 'a', rule: 'Use {answer}.' }, 'Codex');
    assert.deepEqual(await ask({ projects: ['pos'], goal_id: asking.id }), nothing);
    await repo('Task').update(elsewhere.id, { stopped: true });
    assert.deepEqual(await ask({ projects: ['pos'] }), nothing);
    assert.deepEqual(await ask({ projects: ['pos'], goal_id: elsewhere.id }), nothing);
    assert.equal((await ask({ projects: ['arc'], goal_id: first.id })).text.includes('check=true'), true);
    // Goals whose unfinished steps change the same part are one group; a finished step no longer counts.
    const shop = await save({ title: 'Shop', stage: 'ready', jobs: [{ title: 'Pay', touches: ['pay'] }, { title: 'Old', touches: ['old'] }] });
    const bill = await save({ title: 'Bill', stage: 'ready', jobs: [{ title: 'Charge', touches: ['pay'] }] });
    const news = await save({ title: 'News', stage: 'ready', touches: ['old'] });
    await repo('Task').update({ parentTaskId: shop.id, title: 'Old' }, { goalStage: 'done' });
    const steps = await batches.start(me, ...scope, { ...who(), goal_ids: [shop.id, bill.id, news.id] });
    assert.deepEqual(steps.now, [[shop.displayId, bill.displayId], [news.displayId]]);
    assert.deepEqual(steps.goals[0].touches, ['pay']);
    console.log('goal batches: ok');
  } finally {
    await db.destroy();
  }
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
