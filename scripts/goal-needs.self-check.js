// Questions and answers against a real database, and the person-only routes.
const assert = require('node:assert/strict');
const { DataSource } = require('typeorm');
const { Reflector } = require('@nestjs/core');
const { withCluster } = require('./pg-cluster');
const { entities } = require('../dist/database/database.config');
const { GoalsController } = require('../dist/goals/goals.controller');
const { GoalsService } = require('../dist/goals/goals.service');
const { GoalsEventsService } = require('../dist/goals/goals-events.service');
const { GoalJobsService } = require('../dist/goals/goal-jobs.service');
const { NeedsController, PersonOnlyGuard } = require('../dist/goals/needs.controller');
const { NeedsService } = require('../dist/goals/needs.service');
const { ProjectAccessService } = require('../dist/projects/project-access.service');
const { ProjectsService } = require('../dist/projects/projects.service');
const { TasksService } = require('../dist/tasks/tasks.service');

// Only a person answers: the three writes are guarded, and the guard refuses the MCP server.
for (const [name, guarded] of [['answer', true], ['undo', true], ['updateRule', true], ['open', false], ['rules', false]]) {
  const guards = new Reflector().get('__guards__', NeedsController.prototype[name]) ?? [];
  assert.equal(guards.includes(PersonOnlyGuard), guarded, name);
}
const ask = (headers) => new PersonOnlyGuard().canActivate({ switchToHttp: () => ({ getRequest: () => ({ headers }) }) });
const code = (value) => (error) => error.getResponse().code === value;
assert.equal(ask({ origin: 'http://localhost:5173' }), true);
for (const headers of [{}, { 'x-arc-source': 'mcp' }, { origin: 'http://localhost:5173', 'x-arc-source': 'mcp' }]) {
  assert.throws(() => ask(headers), code('ERR-ARC-GOAL-14'));
}

withCluster(async (options) => {
  const db = await new DataSource({ ...options, entities, synchronize: true }).initialize();
  try {
    const repo = (name) => db.getRepository(name);
    const org = await repo('Organization').save({ name: 'Org', slug: 'org' });
    const user = await repo('User').save({ username: 'wes', passwordHash: 'x' });
    const second = await repo('User').save({ username: 'ana', passwordHash: 'x' });
    const stranger = await repo('User').save({ username: 'other', passwordHash: 'x' });
    const project = await repo('Project').save({ organizationId: org.id, name: 'Arc', acronym: 'arc', nextTaskNumber: 1, goalsSince: new Date() });
    for (const who of [user, second]) await repo('ProjectMember').save({ userId: who.id, projectId: project.id });
    await repo('ProjectQaProfile').save({
      projectId: project.id,
      environments: [{ name: 'T', url: 'https://test.local', kind: 'test' }, { name: 'L', url: 'https://live.local' }],
      users: [], fakes: [],
    });

    const access = new ProjectAccessService(repo('User'), repo('ProjectMember'), repo('Project'), repo('Organization'));
    const projects = new ProjectsService(repo('Project'), access, db, {});
    const quiet = { record() {}, async notifyUser() {}, async emitTaskIfQueued() {}, async removeTaskFromAllQueues() {} };
    const pushed = [];
    const push = { async notifyUser(...args) { pushed.push(args); } };
    const tasks = new TasksService(repo('Task'), repo('TaskHistoryEntry'), repo('TaskEvidence'),
      projects, access, db, {}, quiet, quiet, quiet, quiet, { attach: async () => {} }, { get: () => undefined });
    const events = new GoalsEventsService();
    const goals = new GoalsService(db, projects, access, tasks, quiet, quiet, events);
    const needs = new NeedsService(db, access, tasks, push, goals, events);
    const jobs = new GoalJobsService(db, projects, access, goals, events, { emit() {} }, needs);
    const scope = [user.id, org.id, project.id];
    const get = (id) => goals.findOne(...scope, id);
    const row = (id) => repo('Task').findOneByOrFail({ id });

    const system = await goals.createSystem(...scope, { name: 'Payments' });
    const [a, b] = await goals.save(...scope, [
      { title: 'Pix', systemId: system.id, stage: 'running', lines: ['Pays'], jobs: [{ title: 'Build' }] },
      { title: 'Card', systemId: system.id, stage: 'running' },
    ]);
    const decide = {
      question: 'Which provider?', why: 'Money', recommended: 'x',
      options: [{ id: 'x', label: 'Asaas', good: 'g', bad: 'b' }, { id: 'y', label: 'Stripe', good: 'g', bad: 'b' }],
      rule: 'Payments use {answer}.',
    };
    await assert.rejects(needs.open(a.id, 'decide', { ...decide, recommended: undefined }, 'Claude'), code('ERR-ARC-GOAL-10'));

    // Open: asking twice is one need, one notification for the person in the project.
    const first = await needs.open(a.id, 'decide', decide, 'Claude');
    assert.equal((await needs.open(a.id, 'decide', decide, 'Claude')).id, first.id);
    const other = await needs.open(b.id, 'decide', decide, 'Claude');
    assert.equal(pushed.length, 1);
    assert.deepEqual([pushed[0][0], pushed[0][2], pushed[0][3].title, pushed[0][3].body, pushed[0][3].url],
      [user.id, 'needs_you', 'Arc', 'Which provider?', '/goals?goal=arc-1']);
    await needs.withdraw(other.id, 'Claude');
    await assert.rejects(needs.answer(user.id, other.id, { optionId: 'x' }), code('ERR-ARC-GOAL-12'));

    // Two people at the same moment: one answer, one rule, a clear message for the other.
    await assert.rejects(needs.answer(stranger.id, first.id, { optionId: 'x' }), (e) => e.getStatus() === 403 || e.getStatus() === 404);
    const both = await Promise.allSettled([
      needs.answer(user.id, first.id, { optionId: 'x' }),
      needs.answer(second.id, first.id, { optionId: 'y' }),
    ]);
    assert.deepEqual(both.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
    const refused = both.find((r) => r.status === 'rejected').reason;
    assert.equal(refused.getResponse().message, 'Someone already answered this question.');
    assert.equal(await repo('SystemRule').count(), 1);

    // Undo before an agent reads, not after.
    await needs.undo(user.id, first.id);
    assert.deepEqual([await repo('SystemRule').count(), (await get(a.id)).notes.filter((n) => n.kind === 'reply').length,
      (await get(a.id)).need.id], [0, 0, first.id]);
    await needs.answer(user.id, first.id, { optionId: 'x' });
    // A person's read changes nothing; an agent reading another goal of the system uses the rule.
    const controller = new GoalsController(goals, needs);
    const read = (id, headers) => controller.findOne(org.id, project.id, id, { user }, headers);
    await read(b.id, { origin: 'http://localhost:5173' });
    await needs.undo(user.id, first.id);
    await needs.answer(user.id, first.id, { optionId: 'x' });
    const seen = await read(b.id, { 'x-arc-source': 'mcp' });
    assert.deepEqual(seen.rules.map((r) => r.text), ['Payments use Asaas.']);
    await assert.rejects(needs.undo(user.id, first.id), (e) =>
      e.getResponse().message === 'An agent already works with this answer. Change the rule instead.');

    // A goal that waits for a decision is never Ready; the last answer brings it back.
    const [r] = await goals.save(...scope, [{ title: 'Refund', stage: 'ready' }]);
    const stage = async () => (await get(r.id)).stage;
    const ask1 = await needs.open(r.id, 'decide', decide, 'Claude');
    const ask2 = await needs.open(r.id, 'decide', { ...decide, question: 'Which day?' }, 'Claude');
    assert.equal(await stage(), 'discuss');
    await assert.rejects(goals.save(...scope, [{ id: r.id, stage: 'ready' }]), code('ERR-ARC-GOAL-16'));
    await needs.answer(user.id, ask1.id, { optionId: 'x' });
    assert.equal(await stage(), 'discuss');
    await needs.answer(user.id, ask2.id, { optionId: 'x' });
    assert.equal(await stage(), 'ready');
    await needs.undo(user.id, ask2.id);
    assert.equal(await stage(), 'discuss');
    await needs.withdraw(ask2.id, 'Claude');
    assert.equal(await stage(), 'ready');
    await repo('SystemRule').delete({ needId: ask1.id });

    // Rules can be changed and switched off.
    const [rule] = await needs.listRules(user.id, project.id);
    await needs.updateRule(user.id, project.id, rule.id, { active: false });
    assert.equal((await get(b.id)).rules.length, 0);

    // Approve: only a test page, and a newer build asks again.
    const approve = { ask: 'Right?', url: 'https://test.local/pix', checked: ['Phone'], build: 'b1' };
    await assert.rejects(needs.open(a.id, 'approve', { ...approve, url: 'https://live.local/pix' }, 'Claude'),
      code('ERR-ARC-GOAL-10'));
    const old = await needs.open(a.id, 'approve', approve, 'Claude');
    assert.equal((await row(a.id)).status, 'qa_test');
    const fresh = await needs.open(a.id, 'approve', { ...approve, build: 'b2' }, 'Claude');
    assert.equal(fresh.id, old.id);
    await assert.rejects(needs.answer(user.id, fresh.id, { ok: true, build: 'b1' }), (e) =>
      e.getStatus() === 409 && e.getResponse().code === 'ERR-ARC-GOAL-11' && e.getResponse().build === 'b2');
    await assert.rejects(needs.answer(user.id, fresh.id, { ok: true }), code('ERR-ARC-GOAL-10'));

    // Not yet: a line, a note, back to Running; undo takes all of it back.
    await needs.answer(user.id, fresh.id, { ok: false, note: 'Button is off', build: 'b2' });
    let goal = await get(a.id);
    assert.deepEqual([goal.stage, goal.lines.map((l) => l.text), (await row(a.id)).status],
      ['running', ['Pays', 'Not yet: Button is off'], 'in_progress']);
    assert.equal(goal.notes.at(-1).body.text, 'Not yet: Button is off');
    await needs.undo(user.id, fresh.id);
    goal = await get(a.id);
    assert.deepEqual([goal.lines.length, goal.need.id, (await row(a.id)).status], [1, fresh.id, 'qa_test']);

    // Looks right: done only when every line is proved.
    await needs.answer(user.id, fresh.id, { ok: true, build: 'b2' });
    assert.deepEqual([(await row(a.id)).goalStage, (await row(a.id)).status], ['running', 'in_progress']);
    await needs.undo(user.id, fresh.id);
    await repo('GoalLine').update({ taskId: a.id }, { done: true });
    await needs.answer(user.id, fresh.id, { ok: true, build: 'b2' });
    goal = await get(a.id);
    assert.deepEqual([goal.stage, goal.jobs.map((j) => j.state), (await row(a.id)).status], ['done', ['done'], 'done']);

    // The last job of a goal opens the approval, "Not yet" frees it, and an agent that takes it reads the answer.
    const [c] = await goals.save(...scope, [{ title: 'Page', systemId: system.id, stage: 'ready', size: 'small',
      lines: ['Shows'], jobs: [{ title: 'Draw' }, { title: 'Wire' }] }]);
    const who = { id: user.id, username: 'wes' };
    const take = () => jobs.take(who, org.id, project.id, c.id, { mcp_session_id: 's', agent_name: 'Claude' });
    const finish = async (commit) => {
      const taken = await take();
      await jobs.report(who, org.id, project.id, c.id, { job_id: taken.job.id, run_id: taken.run_id, state: 'done',
        commit, reason: 'x', proof: { line_id: taken.lines.at(-1).id, text: `Seen ${commit}` } });
      return taken;
    };
    await finish('c1');
    assert.equal((await get(c.id)).need, null);
    pushed.length = 0;
    const last = await finish('c2');
    goal = await get(c.id);
    assert.deepEqual([goal.stage, (await row(c.id)).status, goal.need.kind, pushed.length], ['running', 'qa_test', 'approve', 1]);
    assert.deepEqual([goal.needs[0].body.url, goal.needs[0].body.build], ['https://test.local', 'c2']);
    await needs.answer(user.id, goal.need.id, { ok: false, note: 'Wrong color', build: 'c2' });
    assert.deepEqual((await get(c.id)).jobs.map((j) => j.state), ['done', 'waiting']);
    await needs.undo(user.id, goal.need.id);
    assert.deepEqual((await get(c.id)).jobs.map((j) => j.state), ['done', 'done']);
    await needs.answer(user.id, goal.need.id, { ok: false, note: 'Wrong color', build: 'c2' });
    const again = await take();
    assert.equal(again.job.id, last.job.id);
    assert.ok(again.notes.some((note) => note.body.text === 'Not yet: Wrong color'));
    await assert.rejects(needs.undo(user.id, goal.need.id), code('ERR-ARC-GOAL-13'));
    await jobs.report(who, org.id, project.id, c.id, { job_id: again.job.id, run_id: again.run_id, state: 'done',
      commit: 'c3', reason: 'x', proof: { line_id: again.lines.at(-1).id, text: 'Fixed' } });
    goal = await get(c.id);
    assert.deepEqual([goal.need.kind, goal.needs.at(-1).body.build], ['approve', 'c3']);
    // Newer code from another job: the old question is gone and a new one asks about the new build.
    const stale = goal.need.id;
    await goals.save(...scope, [{ id: c.id, jobs: [{ title: 'Polish' }], lines: ['Polished'] }]);
    await finish('c4');
    goal = await get(c.id);
    assert.deepEqual([goal.need.kind, goal.needs.at(-1).body.build], ['approve', 'c4']);
    await assert.rejects(needs.answer(user.id, stale, { ok: true, build: 'c3' }), code('ERR-ARC-GOAL-11'));
    await needs.answer(user.id, goal.need.id, { ok: true, build: 'c4' });
    assert.equal((await get(c.id)).stage, 'done');

    // A look the person does not like, said to an agent: the goal is a bug in Ready that can start,
    // both when it was done and when it still waits for "Looks right".
    const dislike = async (text) => {
      const [card] = await goals.save(...scope, [{ id: c.id, kind: 'bug', stage: 'ready', lines: [text], jobs: [{ title: text }] }]);
      assert.deepEqual([card.stage, card.kind, card.need, card.canStart], ['ready', 'bug', null, true], text);
      const { jobs: steps, lines } = await get(c.id);
      assert.deepEqual([steps.at(-1).title, steps.at(-1).state, lines.at(-1).done], [text, 'waiting', false], text);
      assert.ok(steps.slice(0, -1).every((step) => step.state === 'done'), text);
    };
    await dislike('Header is lighter');
    await finish('c5');
    const waiting = (await get(c.id)).need;
    assert.equal(waiting.kind, 'approve');
    await dislike('Header is smaller');
    await assert.rejects(needs.answer(user.id, waiting.id, { ok: true, build: 'c5' }), code('ERR-ARC-GOAL-12'));

    // A yes does not finish a goal whose learned note nobody checked.
    const [d] = await goals.save(...scope, [{ title: 'Learned', systemId: system.id, stage: 'ready', jobs: [{ title: 'Draw' }] }]);
    const learned = await repo('GoalNote').save({ taskId: d.id, kind: 'learned', agent: 'Claude', body: { op: 'add', text: 't', proof: 'p', state: 'unchecked' } });
    const say = async (build) => {
      const need = await needs.open(d.id, 'approve', { ask: 'Right?', url: 'https://test.local', checked: ['Phone'], build }, 'Claude');
      await needs.answer(user.id, need.id, { ok: true, build });
      return (await get(d.id)).stage;
    };
    assert.equal(await say('d1'), 'running');
    await repo('GoalNote').update(learned.id, { body: { ...learned.body, state: 'checked' } });
    assert.equal(await say('d2'), 'done');
    console.log('goal needs: ok');
  } finally {
    await db.destroy();
  }
}).catch((error) => {
  console.error(error);
  process.exit(1);
});
