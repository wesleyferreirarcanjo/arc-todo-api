// Questions and answers against a real database, and the person-only routes.
const assert = require('node:assert/strict');
const { DataSource } = require('typeorm');
const { Reflector } = require('@nestjs/core');
const { withCluster } = require('./pg-cluster');
const { entities } = require('../dist/database/database.config');
const { GoalsController } = require('../dist/goals/goals.controller');
const { GoalsService } = require('../dist/goals/goals.service');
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
  assert.throws(() => ask(headers), code('ERR-ARC-NEED-06'));
}

withCluster(async (options) => {
  const db = await new DataSource({ ...options, entities, synchronize: true }).initialize();
  try {
    const repo = (name) => db.getRepository(name);
    const org = await repo('Organization').save({ name: 'Org', slug: 'org' });
    const user = await repo('User').save({ username: 'wes', passwordHash: 'x' });
    const second = await repo('User').save({ username: 'ana', passwordHash: 'x' });
    const stranger = await repo('User').save({ username: 'other', passwordHash: 'x' });
    const project = await repo('Project').save({ organizationId: org.id, name: 'Arc', acronym: 'arc', nextTaskNumber: 1 });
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
    const goals = new GoalsService(db, projects, access, tasks, quiet, quiet);
    const needs = new NeedsService(db, access, tasks, push, quiet, quiet);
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
    await assert.rejects(needs.open(a.id, 'decide', { ...decide, recommended: undefined }, 'Claude'), code('ERR-ARC-NEED-02'));

    // Open: asking twice is one need, one notification for the person in the project.
    const first = await needs.open(a.id, 'decide', decide, 'Claude');
    assert.equal((await needs.open(a.id, 'decide', decide, 'Claude')).id, first.id);
    const other = await needs.open(b.id, 'decide', decide, 'Claude');
    assert.equal(pushed.length, 1);
    assert.deepEqual([pushed[0][0], pushed[0][2], pushed[0][3].title, pushed[0][3].body, pushed[0][3].url],
      [user.id, 'needs_you', 'Arc', 'Which provider?', '/goals?goal=arc-1']);
    await needs.withdraw(other.id, 'Claude');
    await assert.rejects(needs.answer(user.id, other.id, { optionId: 'x' }), code('ERR-ARC-NEED-04'));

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

    // Rules can be changed and switched off.
    const [rule] = await needs.listRules(user.id, project.id);
    await needs.updateRule(user.id, project.id, rule.id, { active: false });
    assert.equal((await get(b.id)).rules.length, 0);

    // Approve: only a test page, and a newer build asks again.
    const approve = { ask: 'Right?', url: 'https://test.local/pix', checked: ['Phone'], build: 'b1' };
    await assert.rejects(needs.open(a.id, 'approve', { ...approve, url: 'https://live.local/pix' }, 'Claude'),
      code('ERR-ARC-NEED-02'));
    const old = await needs.open(a.id, 'approve', approve, 'Claude');
    assert.equal((await row(a.id)).status, 'qa_test');
    const fresh = await needs.open(a.id, 'approve', { ...approve, build: 'b2' }, 'Claude');
    await assert.rejects(needs.answer(user.id, old.id, { ok: true }), (e) =>
      e.getResponse().code === 'ERR-ARC-NEED-03' && e.getResponse().build === 'b2' && e.getResponse().needId === fresh.id);

    // Not yet: a line, a note, back to Running; undo takes all of it back.
    await needs.answer(user.id, fresh.id, { ok: false, note: 'Button is off' });
    let goal = await get(a.id);
    assert.deepEqual([goal.stage, goal.lines.map((l) => l.text), (await row(a.id)).status],
      ['running', ['Pays', 'Not yet: Button is off'], 'in_progress']);
    assert.equal(goal.notes.at(-1).body.text, 'Not yet: Button is off');
    await needs.undo(user.id, fresh.id);
    goal = await get(a.id);
    assert.deepEqual([goal.lines.length, goal.need.id, (await row(a.id)).status], [1, fresh.id, 'qa_test']);

    // Looks right: done only when every line is proved.
    await needs.answer(user.id, fresh.id, { ok: true });
    assert.deepEqual([(await row(a.id)).goalStage, (await row(a.id)).status], ['running', 'in_progress']);
    await needs.undo(user.id, fresh.id);
    await repo('GoalLine').update({ taskId: a.id }, { done: true });
    await needs.answer(user.id, fresh.id, { ok: true });
    goal = await get(a.id);
    assert.deepEqual([goal.stage, goal.jobs.map((j) => j.state), (await row(a.id)).status], ['done', ['done'], 'done']);
    console.log('goal needs: ok');
  } finally {
    await db.destroy();
  }
}).catch((error) => {
  console.error(error);
  process.exit(1);
});
