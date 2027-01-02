// Holding, silence, stop, proof and the stream, against a real database.
const assert = require('node:assert/strict');
const { randomUUID: uuid } = require('node:crypto');
const { plainToInstance } = require('class-transformer');
const { validate } = require('class-validator');
const { ValidationPipe } = require('@nestjs/common');
const { NestFactory } = require('@nestjs/core');
const { DataSource } = require('typeorm');
const { withCluster } = require('./pg-cluster');
const { entities } = require('../dist/database/database.config');
const { AgentRunsEventsService } = require('../dist/agent-runs/agent-runs-events.service');
const { AgentRunsService } = require('../dist/agent-runs/agent-runs.service');
const { AgentSignalController, AgentSignalDto } = require('../dist/agent-runs/agent-runs.controller');
const { AgentSignals1790902170000 } = require('../dist/migrations/1790902170000-AgentSignals');
const { GoalJobs1790902148000 } = require('../dist/migrations/1790902148000-GoalJobs');
const { GoalAgreement1790902173000 } = require('../dist/migrations/1790902173000-GoalAgreement');
const { ReportJobDto, TakeJobDto } = require('../dist/goals/dto/goal-job.dto');
const { SaveGoalsDto } = require('../dist/goals/dto/goal.dto');
const { NeedsService } = require('../dist/goals/needs.service');
const { GoalJobsService } = require('../dist/goals/goal-jobs.service');
const { GoalsEventsService } = require('../dist/goals/goals-events.service');
const { GoalsService } = require('../dist/goals/goals.service');
const { ProjectAccessService } = require('../dist/projects/project-access.service');
const { ProjectsService } = require('../dist/projects/projects.service');
const { TasksService } = require('../dist/tasks/tasks.service');

const wait = () => new Promise((resolve) => setTimeout(resolve, 300));

withCluster(async (options) => {
  const db = await new DataSource({ ...options, entities, synchronize: true, extra: { max: 30 } }).initialize();
  try {
    // The migration itself, over the table as it was before it.
    const migration = new GoalJobs1790902148000();
    const runner = db.createQueryRunner();
    await runner.query(`ALTER TABLE agent_runs DROP CONSTRAINT "UQ_agent_runs_user_session_project",
      DROP state, DROP step, DROP reason, DROP label, DROP job_id, DROP built_goal_ids,
      ADD CONSTRAINT "UQ_agent_runs_user_session_project" UNIQUE (user_id, mcp_session_id, project_id)`);
    await migration.up(runner);
    await migration.down(runner);
    await migration.up(runner);
    const signals = new AgentSignals1790902170000();
    await signals.down(runner);
    await signals.up(runner);
    await signals.down(runner);
    await signals.up(runner);
    // synchronize writes no check: the old one is put back, as the goals migration named it.
    await runner.query(`ALTER TABLE tasks DROP goal_agreement, DROP job_rules, DROP goal_started_at`);
    await runner.query(`ALTER TABLE goal_notes ADD CONSTRAINT goal_notes_kind_check CHECK (kind IN ('handoff','step','reply'))`);
    const agreed = new GoalAgreement1790902173000();
    await agreed.up(runner);
    await agreed.down(runner);
    await agreed.up(runner);
    await runner.release();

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
    const goalsEvents = new GoalsEventsService();
    const runEvents = new AgentRunsEventsService();
    const goals = new GoalsService(db, projects, access, tasks, quiet, quiet, goalsEvents);
    const needs = new NeedsService(db, access, tasks, { async notifyUser() {} }, goals, goalsEvents);
    const jobs = new GoalJobsService(db, projects, access, goals, goalsEvents, runEvents, needs);
    const runs = new AgentRunsService(repo('AgentRun'), repo('Task'), repo('Project'), repo('ProjectDesignPage'),
      repo('ProjectDesign'), repo('User'), access, projects, db, runEvents, goalsEvents);

    const me = { id: user.id, username: 'wes' };
    const scope = [org.id, project.id];
    const save = async (item) => (await goals.save(user.id, ...scope, [item]))[0];
    const get = (id) => goals.findOne(user.id, ...scope, id);
    const row = (id) => repo('Task').findOneByOrFail({ id });
    const run = (id) => repo('AgentRun').findOneByOrFail({ id });
    const code = (value) => (error) => error.getResponse().code === value;
    const who = (label, session = 's1') => ({ mcp_session_id: session, agent_name: 'Claude Code', ...(label && { agent_label: label }) });
    const take = (goal, label, more = {}, session) => jobs.take(me, ...scope, goal.id, { ...who(label, session), ...more });
    const report = (goal, taken, body) => jobs.report(me, ...scope, goal.id,
      { job_id: taken.check ? goal.id : taken.job.id, run_id: taken.run_id, state: 'working', ...body });
    const expire = (id) => db.query(`UPDATE tasks SET held_until = now() - interval '1 second' WHERE id=$1`, [id]);
    const beat = (more = {}, session = 's1') => runs.heartbeat(user.id, { mcp_session_id: session, agent_name: 'Claude Code', tool: 'x', ...more });
    const tell = (runId, kind, text) => runs.addMessage(user.id, ...scope, runId, kind, text);

    // An agent without a goal is listed too, for members only, and drops out after ten minutes (BR-AGENT-05).
    await beat({ project: 'arc' }, 'loose');
    const loose = async (who = user) => (await runs.listRecent(who.id)).runs.filter((r) => r.project_id === project.id);
    assert.deepEqual((await loose()).map((r) => r.task_id), [null]);
    assert.deepEqual(await loose(stranger), []);
    await db.query(`UPDATE agent_runs SET last_seen_at = now() - interval '5 minutes'`);
    assert.equal((await loose()).length, 1);
    await db.query(`UPDATE agent_runs SET last_seen_at = now() - interval '11 minutes'`);
    assert.deepEqual(await loose(), []);
    await db.query('DELETE FROM agent_runs');

    const seen = [];
    const hidden = [];
    const sub = jobs.stream(user.id).subscribe((m) => seen.push(m));
    const sub2 = jobs.stream(stranger.id).subscribe((m) => hidden.push(m));

    // Twenty agents ask at once for a goal with three jobs.
    const big = await save({ title: 'Big', stage: 'ready', lines: ['One', 'Two'], jobs: [{ title: 'A' }, { title: 'B' }, { title: 'C' }] });
    const all = await Promise.all(Array.from({ length: 20 }, (_, i) => take(big, `h${i}`)));
    const got = all.filter((r) => r.job);
    assert.equal(got.length, 3);
    assert.equal(new Set(got.map((r) => r.job.id)).size, 3);
    assert.equal(new Set(got.map((r) => r.run_id)).size, 3);
    assert.deepEqual([...new Set(all.filter((r) => !r.job).map((r) => r.none))], ['all_held']);
    assert.deepEqual([(await row(big.id)).goalStage, (await row(big.id)).status], ['running', 'in_progress']);
    assert.ok((await get(big.id)).jobs.every((j) => j.runId && j.state === 'working'));

    // Helpers that share a run never share a job, even asking at once.
    const two = await save({ title: 'Shared', stage: 'ready', jobs: [{ title: 'A' }, { title: 'B' }] });
    const shared = await Promise.allSettled([take(two, undefined, {}, 's2'), take(two, undefined, {}, 's2')]);
    assert.deepEqual(shared.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
    assert.equal(shared.find((r) => r.status === 'rejected').reason.getResponse().code, 'ERR-ARC-JOB-01');
    const mine = shared.find((r) => r.status === 'fulfilled').value;
    await assert.rejects(take(big, undefined, {}, 's2'), code('ERR-ARC-JOB-01'));
    assert.equal((await take(two, undefined, { job_id: mine.job.id }, 's2')).job.id, mine.job.id);
    // Stuck: the run may move on, and gets the other job.
    await report(two, mine, { state: 'stuck', reason: 'No key' });
    const moved = await take(two, undefined, {}, 's2');
    assert.notEqual(moved.job.id, mine.job.id);
    assert.equal((await row(mine.job.id)).heldByRunId, null);

    // Silence frees the job; the next agent gets the note and the steps; the old one is refused.
    const one = await save({ title: 'One', stage: 'ready', jobs: [{ title: 'Send', steps: ['Write', 'Send'] }] });
    const first = await take(one, 'first');
    await report(one, first, { step_at: 1, steps: ['Write', 'Send'], note: { done: 'Wrote', next: 'Send it' } });
    assert.equal((await run(first.run_id)).step, 'Send');
    assert.equal((await take(one, 'second')).none, 'all_held');
    await expire(first.job.id);
    const second = await take(one, 'second');
    assert.deepEqual([second.job.id, second.job.stepAt, second.job.steps], [first.job.id, 1, ['Write', 'Send']]);
    assert.equal(second.notes.at(-1).body.next, 'Send it');
    const snapshot = JSON.stringify([await row(first.job.id), await repo('GoalNote').countBy({ taskId: one.id })]);
    await assert.rejects(report(one, first, { state: 'done', step_at: 0, note: { done: 'x', next: 'y' } }), code('ERR-ARC-JOB-02'));
    assert.equal(JSON.stringify([await row(first.job.id), await repo('GoalNote').countBy({ taskId: one.id })]), snapshot);

    // An agent that left no note leaves an automatic one.
    await expire(second.job.id);
    const third = await take(one, 'third');
    assert.match(third.notes.at(-1).body.done, /without a note\. It was at step 2: Send/);

    // A run_id of one goal does nothing on another, and a late agent nobody replaced carries on.
    await assert.rejects(report(big, third, {}), code('ERR-ARC-GOAL-01'));
    await expire(third.job.id);
    await report(one, third, { step: 'Still here' });
    assert.ok((await row(third.job.id)).heldUntil > new Date());

    // Heartbeat: renews, delivers only to a sole live run, never adds an unlabelled one beside helpers.
    const solo = await save({ title: 'Solo', stage: 'ready', jobs: [{ title: 'A' }, { title: 'B' }] });
    const h1 = await take(solo, 'h1', {}, 's3');
    await db.query(`UPDATE tasks SET held_until = now() + interval '1 second' WHERE id=$1`, [h1.job.id]);
    await tell(h1.run_id, 'redirect', 'Use blue');
    const beaten = await beat({ task_id: solo.id }, 's3');
    assert.deepEqual([beaten.run_id, beaten.messages], [h1.run_id, [{ kind: 'redirect', text: 'Use blue' }]]);
    assert.ok((await row(h1.job.id)).heldUntil - Date.now() > 500_000);
    const h2 = await take(solo, 'h2', {}, 's3');
    await tell(h2.run_id, 'redirect', 'Red');
    assert.deepEqual(await beat({ task_id: solo.id }, 's3'), { run_id: null, messages: [] });
    assert.equal(await repo('AgentRun').countBy({ mcpSessionId: 's3' }), 2);
    const answer = await report(solo, h2, {});
    assert.deepEqual(answer.messages.map((m) => [m.kind, m.body]), [['redirect', 'Red']]);
    assert.equal((await report(solo, h2, {})).messages, undefined);

    // Stop by heartbeat: released, stopped, automatic note; the agent's own note is still taken.
    const halt = await save({ title: 'Halt', stage: 'ready', jobs: [{ title: 'A' }] });
    const s = await take(halt, undefined, {}, 's4');
    await tell(s.run_id, 'stop');
    assert.equal((await beat({ task_id: halt.id }, 's4')).messages[0].kind, 'stop');
    assert.deepEqual([(await row(halt.id)).stopped, (await row(s.job.id)).heldByRunId, (await row(s.job.id)).status], [true, null, 'todo']);
    assert.equal((await get(halt.id)).notes.at(-1).body.done, 'Stopped by the person');
    assert.equal((await take(halt, 'x')).none, 'stopped');
    await report(halt, s, { state: 'waiting', note: { done: 'Half', next: 'Rest' } });
    assert.equal((await get(halt.id)).notes.at(-1).body.done, 'Half');
    assert.equal((await row(s.job.id)).heldByRunId, null);
    await report(halt, s, { state: 'waiting', note: { done: 'Half', next: 'Rest' } });
    await goals.carryOn(user.id, ...scope, halt.id);
    const again = await take(halt, 'x');
    assert.equal(again.job.id, s.job.id);
    await assert.rejects(report(halt, s, {}), code('ERR-ARC-JOB-02'));
    // Stop for an agent that never called again.
    await tell(again.run_id, 'stop');
    await expire(again.job.id);
    assert.equal((await take(halt, 'y')).none, 'stopped');
    assert.equal((await row(halt.id)).stopped, true);
    // Stop delivered by a report that carries its note: no automatic one.
    await goals.carryOn(user.id, ...scope, halt.id);
    const z = await take(halt, 'z');
    await tell(z.run_id, 'stop');
    const before = await repo('GoalNote').countBy({ taskId: halt.id });
    const stopped = await report(halt, z, { note: { done: 'Mine', next: '' } });
    assert.equal(stopped.messages[0].kind, 'stop');
    assert.equal(await repo('GoalNote').countBy({ taskId: halt.id }), before + 1);
    assert.equal((await row(z.job.id)).heldByRunId, null);

    // Touches and waiting.
    const touch = await save({ title: 'Touch', stage: 'ready', jobs: [{ title: 'A' }, { title: 'B' }] });
    await db.query(`UPDATE tasks SET touches='{api}' WHERE parent_task_id=$1`, [touch.id]);
    await take(touch, 't1');
    assert.deepEqual(await take(touch, 't2'), { none: 'touches', holder: 'Claude Code (t1)' });
    const later = await save({ title: 'Later', stage: 'ready', after: [touch.id], jobs: [{ title: 'A' }] });
    assert.equal((await take(later, 'w')).none, 'waits');
    const idea = await save({ title: 'Idea', jobs: [{ title: 'A' }] });
    assert.equal((await take(idea, 'w')).none, 'not_ready');

    // Two steps that do not depend on each other are held at once; a waiting step is skipped and given out later.
    const module_ = await save({ title: 'Module', stage: 'ready', agents: 2, jobs: [
      { title: 'Base', touches: ['db'] },
      { title: 'Screen', after: ['Base'], touches: ['web'] },
      { title: 'Docs', touches: ['docs'] },
    ] });
    const steps = async () => (await get(module_.id)).jobs;
    const [baseStep, screenStep] = await steps();
    assert.equal((await get(module_.id)).agents, 2);
    assert.deepEqual([screenStep.waitsFor, screenStep.touches], [[baseStep.displayId], ['web']]);
    const both = await Promise.all([take(module_, 'p1'), take(module_, 'p2')]);
    assert.deepEqual(both.map((r) => r.job?.title).sort(), ['Base', 'Docs']);
    const waiting = { none: 'step_waits', for: [baseStep.displayId] };
    assert.deepEqual(await take(module_, 'p3'), waiting);
    assert.deepEqual(await take(module_, 'p3', { job_id: screenStep.id }), waiting);
    // A held step keeps what it waits for and touches.
    await save({ id: module_.id, jobs: [{ title: 'Base', after: ['Docs'], touches: ['x'] }] });
    assert.deepEqual([(await steps())[0].touches, (await row(baseStep.id)).afterIds], [['db'], []]);
    await report(module_, both.find((r) => r.job.title === 'Base'), { state: 'done' });
    const screen = await take(module_, 'p3');
    assert.deepEqual([screen.job.title, screen.job.waitsFor], ['Screen', []]);
    // A step that meets another goal's held step is passed over, not the whole goal.
    const beside = await save({ title: 'Beside', stage: 'ready', jobs: [
      { title: 'Meets', touches: ['web'] }, { title: 'Free', touches: ['mail'] },
    ] });
    assert.equal((await take(beside, 'b1')).job.title, 'Free');
    assert.deepEqual([(await take(beside, 'b2')).none, (await steps())[1].card], ['touches', undefined]);

    // Steps are named by title, number or id, also ones saved in the same call. A circle or a stranger saves nothing.
    const chain = await save({ title: 'Chain', stage: 'ready', jobs: [{ title: 'Last', after: ['First'] }, { title: 'First' }] });
    const [last, head] = (await get(chain.id)).jobs;
    assert.deepEqual(last.waitsFor, [head.displayId]);
    assert.equal((await take(chain, 'c')).job.id, head.id);
    await save({ id: chain.id, jobs: [{ title: 'Third', after: [head.displayId, last.id] }] });
    assert.deepEqual((await get(chain.id)).jobs[2].waitsFor.sort(), [last.displayId, head.displayId].sort());
    const count = await repo('Task').count();
    for (const [sent, error] of [
      [[{ title: 'New' }, { title: 'Last', after: ['Third'] }], 'ERR-ARC-GOAL-07'],
      [[{ title: 'A1', after: ['A2'] }, { title: 'A2', after: ['A1'] }], 'ERR-ARC-GOAL-07'],
      [[{ title: 'Self', after: ['Self'] }], 'ERR-ARC-GOAL-07'],
      [[{ title: 'New', after: ['Nothing'] }], 'ERR-ARC-GOAL-06'],
      [[{ title: 'New', after: [screen.job.displayId] }], 'ERR-ARC-GOAL-06'],
    ]) await assert.rejects(save({ id: chain.id, jobs: sent }), code(error));
    assert.equal(await repo('Task').count(), count);
    assert.deepEqual((await row(last.id)).afterIds, [head.id]);

    // Proof and the second check.
    const proved = await save({ title: 'Proved', stage: 'ready', size: 'medium', lines: ['Works', 'Refuses'], jobs: [{ title: 'Build' }] });
    await repo('Task').update({ parentTaskId: proved.id }, { category: 'coding' });
    const builder = await take(proved, 'builder');
    const [l1, l2] = builder.lines;
    assert.equal((await take(proved, 'checker', { check: true })).none, 'not_built');
    await assert.rejects(report(proved, builder, { state: 'done', reason: 'x' }), code('ERR-ARC-JOB-03'));
    await assert.rejects(report(proved, builder, { proof: { line_id: uuid(), text: 'x' } }), code('ERR-ARC-JOB-04'));
    await report(proved, builder, { proof: { line_id: l1.id, text: 'Ran it' } });
    await db.query("UPDATE tasks SET updated_at='2020-01-01' WHERE id=$1", [builder.job.id]);
    await report(proved, builder, { state: 'done', commit: 'abc123', proof: { line_id: l2.id, text: 'Saw it' } });
    // The charts read this as when the job was finished.
    assert.ok((await row(builder.job.id)).updatedAt.getFullYear() > 2020);
    let goal = await get(proved.id);
    assert.deepEqual([goal.stage, goal.reason, goal.lines.map((l) => l.proof.by), goal.jobs[0].state],
      ['running', 'Waiting for a second check', ['Claude Code (builder)', 'Claude Code (builder)'], 'done']);
    assert.equal(goal.notes.at(-1).body.code, 'abc123');
    assert.equal((await take(proved, 'builder', { check: true })).none, 'built_by_you');
    assert.equal((await take(proved, 'late')).none, 'needs_check');
    const checker = await take(proved, 'checker', { check: true });
    assert.equal(checker.check, true);
    assert.equal((await take(proved, 'checker2', { check: true })).none, 'all_held');
    await report(proved, checker, { state: 'stuck', reason: 'Line 2: it accepts anyone' });
    goal = await get(proved.id);
    assert.deepEqual([goal.lines.map((l) => l.done), goal.jobs[0].state, goal.reason], [[true, false], 'waiting', undefined]);
    assert.equal(goal.notes.at(-1).body.next, 'Line 2: it accepts anyone');
    assert.equal((await row(proved.id)).heldByRunId, null);
    const fix = await take(proved, 'builder');
    await report(proved, fix, { state: 'done', commit: 'def', proof: { line_id: l2.id, text: 'Refused now' } });
    const check2 = await take(proved, 'checker', { check: true });
    await report(proved, check2, { state: 'done', proof: { line_id: l2.id, text: 'Refused for a stranger' } });
    assert.deepEqual([(await row(proved.id)).goalStage, (await row(proved.id)).status], ['done', 'done']);
    assert.equal((await take(proved, 'late')).none, 'done');

    // A small goal finishes without it; a goal without jobs gets one.
    const small = await save({ title: 'Small', stage: 'ready', size: 'small', lines: ['Done'] });
    const quick = await take(small, 'q');
    assert.equal(quick.job.title, 'Small');
    await report(small, quick, { state: 'done', proof: { line_id: quick.lines[0].id, text: 'Checked' } });
    assert.equal((await row(small.id)).goalStage, 'done');

    // Rules: another goal's step that names one is passed over, and its other step is given.
    const ruled = (title, ...rules) => ({ title, rules });
    const owner = await save({ title: 'Owner', stage: 'ready', size: 'small', jobs: [ruled('Price', 'BR-A-1'), ruled('Again', 'BR-A-1')] });
    const asker = await save({ title: 'Asker', stage: 'ready', jobs: [ruled('Same rule', 'BR-A-1'), { title: 'Apart' }] });
    const price = await take(owner, 'o1');
    assert.deepEqual([price.job.rules, price.agreement, price.learned], [['BR-A-1'], [], []]);
    // Steps of one goal never block each other.
    const twin = await take(owner, 'o2');
    assert.equal(twin.job.title, 'Again');
    assert.equal((await take(asker, 'a1')).job.title, 'Apart');
    const blocked = { none: 'rule_held', for: [owner.displayId] };
    const [same] = (await get(asker.id)).jobs;
    assert.deepEqual(await take(asker, 'a2'), blocked);
    assert.deepEqual(await take(asker, 'a2', { job_id: same.id }), blocked);
    assert.deepEqual(same.ruleWait, { rule: 'BR-A-1', goal: owner.displayId });
    assert.equal((await get(owner.id)).jobs.some((j) => j.ruleWait), false);
    // The rule stays the goal's until the whole goal is done; stopped, it is free.
    await report(owner, price, { state: 'done' });
    assert.deepEqual(await take(asker, 'a2'), blocked);
    await db.query('UPDATE tasks SET stopped=true WHERE id=$1', [owner.id]);
    // A held step still keeps it.
    assert.deepEqual(await take(asker, 'a2'), blocked);
    await expire(twin.job.id);
    assert.equal((await get(asker.id)).jobs[0].ruleWait, undefined);
    await goals.carryOn(user.id, ...scope, owner.id);
    assert.deepEqual(await take(asker, 'a2'), blocked);
    await report(owner, await take(owner, 'o2'), { state: 'done' });
    assert.equal((await row(owner.id)).goalStage, 'done');
    assert.equal((await take(asker, 'a2')).job.title, 'Same rule');

    // Two rules crosswise: the goal that started first gets both, so they never wait for each other.
    const x = await save({ title: 'X', stage: 'ready', jobs: [ruled('x1', 'BR-X-1'), ruled('x2', 'BR-Y-1')] });
    const y = await save({ title: 'Y', stage: 'ready', jobs: [ruled('y1', 'BR-Y-1'), ruled('y2', 'BR-X-1'), { title: 'y3' }] });
    assert.equal((await take(x, 'x1')).job.title, 'x1');
    assert.equal((await take(y, 'y1')).job.title, 'y3');
    assert.deepEqual(await take(y, 'y2'), { none: 'rule_held', for: [x.displayId] });
    assert.equal((await take(x, 'x2')).job.title, 'x2');
    // X now waits for Y: it owns only what its held steps name, so Y can finish.
    await save({ id: x.id, after: [y.id] });
    assert.deepEqual(await take(y, 'y2'), { none: 'rule_held', for: [x.displayId] });
    for (const step of (await get(x.id)).jobs) await expire(step.id);
    assert.equal((await get(y.id)).jobs.some((j) => j.ruleWait), false);
    await save({ id: x.id, after: [] });
    // The rules of a step change like what it touches: not while it is held.
    await save({ id: y.id, jobs: [{ title: 'y1', rules: [] }, { title: 'y3', rules: ['BR-Z-1'] }] });
    assert.deepEqual((await get(y.id)).jobs.map((j) => j.rules), [[], ['BR-X-1'], []]);

    // The agreement: saved with the steps it names, read with numbers, replaced whole.
    const team = await save({ title: 'Team', stage: 'ready', size: 'small', lines: ['Agreed'],
      jobs: [{ title: 'Api' }, { title: 'Web' }],
      agreement: [{ text: 'Names', owner: 'Api' }, { text: 'Colors', owner: 'person' }, { text: 'Order' }] });
    const [api, web] = (await get(team.id)).jobs;
    assert.deepEqual((await get(team.id)).agreement,
      [{ text: 'Names', owner: api.displayId }, { text: 'Colors', owner: 'person' }, { text: 'Order', owner: 'lead' }]);
    await save({ id: team.id, agreement: [{ text: 'Shapes', owner: web.displayId }, { text: 'Sizes', owner: api.id }] });
    const shapes = [{ text: 'Shapes', owner: web.displayId }, { text: 'Sizes', owner: api.displayId }];
    assert.deepEqual((await get(team.id)).agreement, shapes);
    await assert.rejects(save({ id: team.id, title: 'Renamed', agreement: [{ text: 'x', owner: 'Nobody' }] }), code('ERR-ARC-GOAL-06'));
    assert.deepEqual([(await get(team.id)).title, (await get(team.id)).agreement], ['Team', shapes]);
    const points = async (agreement) => (await validate(plainToInstance(SaveGoalsDto, { items: [{ title: 't', agreement }] }),
      { whitelist: true, forbidNonWhitelisted: true })).length;
    assert.equal(await points(Array.from({ length: 20 }, () => ({ text: 'x'.repeat(300) }))), 0);
    for (const bad of [Array.from({ length: 21 }, () => ({ text: 'x' })), [{ text: 'x'.repeat(301) }], [{ text: '' }]]) {
      assert.equal(await points(bad), 1);
    }

    // Learned notes: kept for this goal, judged by another agent.
    const added = { op: 'add', rule: 'BR-A', page: '/concepts/domain.md', code: '`a.ts` -> `f`', text: 'New rule', proof: 'Test' };
    const changed = { op: 'change', rule: 'BR-A-1', before: 'Old', text: 'Newer', proof: 'Test' };
    const first_ = await take(team, 'api');
    assert.deepEqual(first_.agreement, shapes);
    await report(team, first_, { state: 'done', learned: [added, changed] });
    const second_ = await take(team, 'web');
    assert.deepEqual(second_.learned.map((n) => n.state), ['unchecked', 'unchecked']);
    const noteOf = (list, op) => list.find((n) => n.op === op);
    const one_ = noteOf(second_.learned, 'add');
    assert.deepEqual({ ...one_, id: 0, createdAt: 0 },
      { ...added, id: 0, createdAt: 0, before: null, state: 'unchecked', why: null, by: 'Claude Code (api)' });
    assert.equal(second_.notes.some((n) => n.kind === 'learned'), false);
    // Not a note for the next agent: an agent that left only this still gets the automatic one.
    await expire(second_.job.id);
    await report(team, second_, { learned: [{ op: 'remove', rule: 'BR-A-2', before: 'Gone', text: 'No code left', proof: 'Search' }] });
    await expire(second_.job.id);
    const third_ = await take(team, 'web2');
    assert.match(third_.notes.at(-1).body.done, /without a note/);
    const other_ = await save({ title: 'Other', stage: 'ready', jobs: [{ title: 'A' }] });
    assert.deepEqual((await take(other_, 'n')).learned, []);
    // A builder cannot judge, and a small goal with an unchecked note waits for the second check.
    const yes = { id: one_.id, ok: true };
    await assert.rejects(report(team, third_, { checked: [yes] }), code('ERR-ARC-JOB-06'));
    await report(team, third_, { state: 'done', proof: { line_id: third_.lines[0].id, text: 'Seen' } });
    assert.deepEqual([(await get(team.id)).stage, (await get(team.id)).reason], ['running', 'Waiting for a second check']);
    assert.equal((await take(team, 'api', { check: true })).none, 'built_by_you');
    const judge = await take(team, 'judge', { check: true });
    await assert.rejects(report(team, judge, { state: 'done' }), code('ERR-ARC-JOB-05'));
    await assert.rejects(report(team, judge, { checked: [{ id: uuid(), ok: true }] }), code('ERR-ARC-JOB-07'));
    const own = { op: 'change', rule: 'BR-A-3', before: 'a', text: 'b', proof: 'c' };
    await report(team, judge, { learned: [own] });
    const notes_ = (await get(team.id)).learned;
    await assert.rejects(report(team, judge, { checked: [{ id: notes_.find((n) => n.rule === 'BR-A-3').id, ok: true }] }),
      code('ERR-ARC-JOB-06'));
    await report(team, judge, { checked: [yes, { id: noteOf(notes_, 'remove').id, ok: false, why: 'Still used' }] });
    await assert.rejects(report(team, judge, { state: 'done' }), code('ERR-ARC-JOB-05'));
    assert.equal((await get(team.id)).stage, 'running');
    // Another agent judges the rest, once the first one's hold ran out.
    await expire(team.id);
    const judge2 = await take(team, 'judge2', { check: true });
    assert.deepEqual(judge2.learned.map((n) => n.rule).sort(), ['BR-A', 'BR-A-1', 'BR-A-3']);
    const rest = judge2.learned.filter((n) => n.state === 'unchecked').map((n) => ({ id: n.id, ok: true }));
    await report(team, judge2, { state: 'done', checked: rest });
    const final_ = await get(team.id);
    assert.deepEqual([final_.stage, final_.learned.map((n) => n.state).sort(), noteOf(final_.learned, 'remove').why],
      ['done', ['checked', 'checked', 'checked', 'refused'], 'Still used']);

    // A learned note and a verdict need their fields.
    const learn = async (more) => (await validate(plainToInstance(ReportJobDto, { job_id: uuid(), run_id: uuid(), state: 'working', ...more }),
      { whitelist: true, forbidNonWhitelisted: true })).length;
    const remove = { op: 'remove', rule: 'BR-A-1', before: 'b', text: 't', proof: 'p' };
    assert.equal(await learn({ learned: [added, changed, remove, { ...added, rule: undefined }] }), 0);
    for (const [note, field] of [[added, 'page'], [added, 'code'], [added, 'text'], [added, 'proof'],
      [changed, 'rule'], [changed, 'before'], [remove, 'rule'], [remove, 'before']]) {
      assert.equal(await learn({ learned: [{ ...note, [field]: undefined }] }), 1, field);
    }
    assert.equal(await learn({ learned: [{ ...added, text: 'x'.repeat(1001) }] }), 1);
    assert.equal(await learn({ learned: Array.from({ length: 21 }, () => added) }), 1);
    assert.equal(await learn({ checked: [{ id: uuid(), ok: false }] }), 1);
    assert.equal(await learn({ checked: [{ id: uuid(), ok: false, why: 'no' }, { id: uuid(), ok: true }] }), 0);

    // Signs: the key of a take speaks for its run only, and an older sign never wins.
    const signed = await save({ title: 'Signed', stage: 'ready', jobs: [{ title: 'Alpha' }, { title: 'Beta' }] });
    const a = await take(signed, 'a', {}, 's5');
    const b = await take(signed, 'b', {}, 's5');
    assert.match(a.signal, /^[\w-]{43}$/);
    assert.notEqual(a.signal, b.signal);
    assert.notEqual((await run(a.run_id)).signalHash, a.signal);
    const soon = () => db.query(
      `UPDATE tasks SET held_until = now() + interval '1 minute' WHERE id = ANY($1::uuid[])`, [[a.job.id, b.job.id]]);
    const left = async (taken) => (await row(taken.job.id)).heldUntil - Date.now();
    const listed = async () => (await runs.listRecent(user.id)).runs;
    const out = async (taken) => (await listed()).find((r) => r.id === taken.run_id);
    const t = Date.now();
    await soon();
    await assert.rejects(runs.signal('wrong', 'working', t), code('ERR-ARC-AGENT-01'));
    assert.ok((await left(a)) < 70_000);
    await runs.signal(a.signal, 'working', t);
    assert.ok((await left(a)) > 500_000);
    assert.ok((await left(b)) < 70_000);
    let seenA = await out(a);
    assert.deepEqual([seenA.label, seenA.job_title, seenA.signal, seenA.ended_at, seenA.end_kind, seenA.stopping],
      ['a', 'Alpha', true, null, null, false]);
    await runs.signal(b.signal, 'lost', t);
    await runs.signal(a.signal, 'ended', t + 2);
    await runs.signal(a.signal, 'working', t + 1);
    await runs.signal(a.signal, 'working', t + 2);
    assert.deepEqual([(await out(a)).end_kind, (await out(b)).end_kind, (await out(b)).signal], ['ended', 'lost', false]);
    await runs.signal(a.signal, 'working', t + 3);
    assert.deepEqual([(await out(a)).end_kind, (await out(a)).ended_at], [null, null]);
    // Two signs at once: the higher seq stays.
    await Promise.all([runs.signal(a.signal, 'ended', t + 5), runs.signal(a.signal, 'working', t + 4)]);
    assert.deepEqual([(await run(a.run_id)).endKind, (await run(a.run_id)).signalSeq], ['ended', String(t + 5)]);
    // A stop shows until the agent hears it.
    await tell(b.run_id, 'stop');
    assert.equal((await out(b)).stopping, true);
    await runs.signal(b.signal, 'working', t + 6);
    assert.equal((await out(b)).stopping, true);
    assert.equal((await report(signed, b, {})).messages[0].kind, 'stop');
    assert.deepEqual([(await out(b)).stopping, (await out(b)).stopped, (await out(a)).stopped], [false, true, false]);
    await goals.carryOn(user.id, ...scope, signed.id);
    // An ended run stays listed, however old, until another run takes its job.
    await db.query(`UPDATE agent_runs SET last_seen_at = now() - interval '1 hour' WHERE id=$1`, [a.run_id]);
    assert.equal((await out(a)).job_title, 'Alpha');
    await expire(a.job.id);
    assert.ok(await out(a));
    const heir = await take(signed, 'c', { job_id: a.job.id }, 's5');
    assert.equal(await out(a), undefined);
    // A new take ends the old key.
    const newer = await take(signed, 'c', { job_id: a.job.id }, 's5');
    await assert.rejects(runs.signal(heir.signal, 'working', t), code('ERR-ARC-AGENT-01'));
    await runs.signal(newer.signal, 'working', 1);
    await report(signed, newer, { state: 'done' });
    // A finished step is not held: an ended run goes at once.
    await runs.signal(newer.signal, 'ended', 2);
    assert.equal(await out(newer), undefined);

    // The route itself: no login, strict body, 204.
    const app = await NestFactory.create(
      { module: class {}, controllers: [AgentSignalController], providers: [{ provide: AgentRunsService, useValue: runs }] },
      { logger: false },
    );
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.listen(0, '127.0.0.1');
    const post = async (body) => (await fetch(`${await app.getUrl()}/agent-runs/signal`,
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).status;
    assert.equal(await post({ key: newer.signal, kind: 'working', seq: 3 }), 204);
    assert.equal(await post({ key: newer.signal, kind: 'working', seq: '4' }), 400);
    await app.close();

    // The stream: goal cards and runs, only for members.
    await wait();
    assert.equal(seen[0].type, 'heartbeat');
    const card = seen.filter((m) => m.type === 'goal' && m.data.id === small.id).at(-1).data;
    assert.deepEqual([card.stage, card.displayId], ['done', small.displayId]);
    const live = seen.find((m) => m.type === 'run' && m.data.id === quick.run_id).data;
    assert.deepEqual([live.task_id, live.job_id, live.is_mine, live.state], [small.id, quick.job.id, true, 'working']);
    // A step is no card: the board is told to let it go.
    goalsEvents.goal(project.id, (await get(big.id)).jobs[0].id);
    await wait();
    assert.equal(seen.at(-1).type, 'gone');
    assert.deepEqual(hidden.map((m) => m.type), ['heartbeat']);
    sub.unsubscribe();
    sub2.unsubscribe();

    // Outsiders and bad bodies.
    await assert.rejects(jobs.take({ id: stranger.id, username: 'o' }, ...scope, big.id, who()));
    await assert.rejects(jobs.report({ id: stranger.id, username: 'o' }, ...scope, solo.id, { run_id: h2.run_id, job_id: h2.job.id, state: 'done' }));
    const check = async (type, body) => (await validate(plainToInstance(type, body), { whitelist: true, forbidNonWhitelisted: true })).length;
    assert.equal(await check(TakeJobDto, { ...who('a'), job_id: uuid(), check: true }), 0);
    assert.equal(await check(TakeJobDto, who('x'.repeat(61))), 1);
    assert.equal(await check(AgentSignalDto, { key: 'k', kind: 'lost', seq: t }), 0);
    for (const bad of [{ key: 'x'.repeat(101) }, { kind: 'dead' }, { seq: 0 }, { seq: 1.5 }, { key: undefined }, { extra: 1 }]) {
      assert.equal(await check(AgentSignalDto, { key: 'k', kind: 'lost', seq: t, ...bad }), 1);
    }
    const full = { job_id: uuid(), run_id: uuid(), state: 'done', step: 's', step_at: 0, steps: ['a'], reason: 'r', commit: 'c',
      proof: { line_id: uuid(), text: 't', url: 'u' }, note: { done: 'd', next: 'n', decided: 'd', avoid: 'a', code: 'c' } };
    assert.equal(await check(ReportJobDto, full), 0);
    assert.equal(await check(ReportJobDto, { ...full, note: { done: 'x'.repeat(1001), next: '' } }), 1);
    assert.equal(await check(ReportJobDto, { ...full, proof: { line_id: uuid(), text: 't', by: 'me' } }), 1);
    console.log('goal jobs routes: ok');
  } finally {
    await db.destroy();
  }
}).catch((error) => {
  console.error(error);
  process.exit(1);
});
