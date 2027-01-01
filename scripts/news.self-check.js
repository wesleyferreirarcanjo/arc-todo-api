// News against a real database: who reads what, what counts as new, and who may change an entry.
const assert = require('node:assert/strict');
const { randomUUID: uuid } = require('node:crypto');
const { DataSource } = require('typeorm');
const { withCluster } = require('./pg-cluster');
const { entities } = require('../dist/database/database.config');
const { News1790902160000 } = require('../dist/migrations/1790902160000-News');
const { AgentRunsEventsService } = require('../dist/agent-runs/agent-runs-events.service');
const { GoalJobsService } = require('../dist/goals/goal-jobs.service');
const { GoalsEventsService } = require('../dist/goals/goals-events.service');
const { GoalsService } = require('../dist/goals/goals.service');
const { NeedsService } = require('../dist/goals/needs.service');
const { ProjectsService } = require('../dist/projects/projects.service');
const { TasksService } = require('../dist/tasks/tasks.service');
const { NewsService } = require('../dist/news/news.service');
const { ProjectAccessService } = require('../dist/projects/project-access.service');
const { ListNewsDto } = require('../dist/news/dto/news.dto');
const { validateSync } = require('class-validator');

/** The place of an entry in the list, as the browser sends it. */
const cursor = (entry) => `${entry.publishedAt.toISOString()}_${entry.id}`;

/** A finished goal is a change, whichever way it was finished, and only once. */
async function changes({ db, repo, org, access, news, titles, admin, ana, cai, project }) {
  const quiet = { record() {}, async emitTaskIfQueued() {}, async removeTaskFromAllQueues() {} };
  const push = { async notifyUser() {} };
  const projects = new ProjectsService(repo('Project'), access, db, {});
  const tasks = new TasksService(repo('Task'), repo('TaskHistoryEntry'), repo('TaskEvidence'),
    projects, access, db, {}, quiet, push, quiet, quiet, { attach: async () => {} }, { get: () => undefined });
  const events = new GoalsEventsService();
  const goals = new GoalsService(db, projects, access, tasks, quiet, quiet, events, push);
  const needs = new NeedsService(db, access, tasks, push, goals, events);
  const jobs = new GoalJobsService(db, projects, access, goals, events, new AgentRunsEventsService(), needs);
  const c = await project('ccc', [ana, cai]);
  const scope = [org.id, c.id];
  const save = async (item) => (await goals.save(ana.id, ...scope, [item]))[0];
  const list = async (who = cai) => (await news.list(who.id, { projectId: c.id })).entries;

  const goal = await save({ title: 'Pix works', objective: 'People pay with Pix.', stage: 'backlog', jobs: [{ title: 'Build' }] });
  for (const stage of ['discuss', 'ready', 'running']) await save({ id: goal.id, stage });
  const [job] = await repo('Task').find({ where: { parentTaskId: goal.id } });
  await tasks.update(ana.id, ...scope, job.id, { status: 'done' });
  assert.deepEqual(await list(), [], 'stages and jobs make no entry');

  await save({ id: goal.id, stage: 'done' });
  const [made] = await list();
  assert.deepEqual([made.kind, made.title, made.body, made.goalUrl, made.isNew, made.important, made.canEdit],
    ['change', 'Pix works', 'People pay with Pix.', '/goals?goal=ccc-1', true, false, false]);
  assert.ok((await list(ana))[0].canEdit, 'the creator of the goal may change it');

  await news.update(ana.id, made.id, { title: 'Pay with Pix', body: '' });
  await save({ id: goal.id, stage: 'running' });
  assert.deepEqual(await list(), [], 'a reopened goal is not in News');
  await new Promise((resolve) => setTimeout(resolve, 10));
  await save({ id: goal.id, stage: 'done' });
  const [again, ...rest] = await list();
  assert.deepEqual([again.id, again.title, again.body, rest.length], [made.id, 'Pay with Pix', '', 0]);
  assert.ok(again.publishedAt > made.publishedAt);

  await news.takeDown(admin.id, made.id);
  await save({ id: goal.id, stage: 'running' });
  await save({ id: goal.id, stage: 'done' });
  assert.deepEqual(await list(), [], 'taken down stays down');

  // The old status, and an agent's last job.
  const card = await save({ title: 'By status', stage: 'ready' });
  await tasks.update(cai.id, ...scope, card.id, { status: 'done' });
  const small = await save({ title: 'By agent', stage: 'ready', size: 'small', lines: ['Works'], jobs: [{ title: 'Do' }] });
  const run = await jobs.take({ id: ana.id, username: 'ana' }, ...scope, small.id, { mcp_session_id: 's', agent_name: 'Claude' });
  await jobs.report({ id: ana.id, username: 'ana' }, ...scope, small.id, {
    run_id: run.run_id, job_id: run.job.id, state: 'done', proof: { line_id: run.lines[0].id, text: 'Saw it' },
  });
  assert.deepEqual(await titles(cai, { projectId: c.id }), ['By agent', 'By status']);
  assert.deepEqual(await titles(cai, { projectId: c.id, kind: 'notice' }), []);

  // News broken: the goal is still finished.
  const last = await save({ title: 'Without News', stage: 'ready' });
  await db.query('ALTER TABLE news_entries RENAME TO news_entries_away');
  await save({ id: last.id, stage: 'done' });
  await db.query('ALTER TABLE news_entries_away RENAME TO news_entries');
  assert.equal((await repo('Task').findOneByOrFail({ id: last.id })).goalStage, 'done');
}

withCluster(async (options) => {
  const db = await new DataSource({ ...options, entities, synchronize: true }).initialize();
  const runner = db.createQueryRunner();
  try {
    // The tables of the migration take the place of the ones made from the entities.
    const migration = new News1790902160000();
    await migration.down(runner);
    await migration.up(runner);

    const repo = (name) => db.getRepository(name);
    const org = await repo('Organization').save({ name: 'Org', slug: 'org' });
    const person = async (username, isAdmin = false) => repo('User').save({ username, passwordHash: 'x', isAdmin });
    const [admin, ana, bia, cai] = [await person('admin', true), await person('ana'), await person('bia'), await person('cai')];
    await db.query(`UPDATE users SET created_at = now() - interval '1 day'`);
    const project = async (acronym, members) => {
      const made = await repo('Project').save(
        { organizationId: org.id, name: acronym, acronym, nextTaskNumber: 1, goalsSince: new Date() });
      for (const who of members) await repo('ProjectMember').save({ userId: who.id, projectId: made.id });
      return made;
    };
    const a = await project('aaa', [ana, cai]);
    const b = await project('bbb', [bia]);

    const access = new ProjectAccessService(repo('User'), repo('ProjectMember'), repo('Project'), repo('Organization'));
    const sent = [];
    const push = { broken: false, async notifyUser(to, actor, kind, payload) {
      if (this.broken) throw new Error('push is down');
      if (to !== actor) sent.push({ to, ...payload, kind });
    } };
    const taken = async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      return sent.splice(0);
    };
    const news = new NewsService(db, access, push);
    const titles = async (who, query = {}) => (await news.list(who.id, query)).entries.map((e) => e.title);
    const count = async (who) => (await news.count(who.id)).count;
    const refused = (promise, code) => assert.rejects(promise, (err) => {
      if (!err.getResponse) throw err;
      return err.getResponse().code === code;
    });
    const at = (id, time) => db.query('UPDATE news_entries SET published_at = $2 WHERE id = $1', [id, time]);
    const write = (who, where, title, more = {}) =>
      news.create(who.id, { projectId: where.id, title, body: 'Text', ...more });

    // Readers: the members of the project and administrators.
    const first = await write(ana, a, '  First  ');
    const second = await write(ana, a, 'Second');
    const other = await write(bia, b, 'Other');
    await at(first.id, '2026-12-30T10:00:00.123Z');
    await at(second.id, '2026-12-31T10:00:00.123Z');
    await at(other.id, '2026-12-31T12:00:00.123Z');
    await db.query(`UPDATE users SET created_at = '2026-12-01'`);
    assert.deepEqual(await titles(ana), ['Second', 'First']);
    assert.deepEqual(await titles(bia), ['Other']);
    assert.deepEqual(await titles(admin), ['Other', 'Second', 'First']);
    assert.deepEqual(await titles(admin, { projectId: a.id }), ['Second', 'First']);
    assert.deepEqual(await titles(bia, { projectId: a.id }), []);
    await refused(write(bia, a, 'Not mine'), 'ERR-ARC-ACL-02');
    for (const call of [news.update(bia.id, first.id, { title: 'x' }), news.takeDown(bia.id, first.id), news.putBack(bia.id, first.id)]) {
      await refused(call, 'ERR-ARC-NEWS-01');
    }

    // New: not for the writer, gone after the visit, back for what comes later, marks kept for the visit.
    assert.deepEqual([await count(ana), await count(cai), await count(bia), await count(admin)], [0, 2, 0, 3]);
    const visit = await news.list(cai.id, { limit: 1 });
    assert.deepEqual([visit.more, visit.entries[0].isNew, visit.entries[0].canEdit], [true, true, false]);
    assert.deepEqual(await news.seen(cai.id, visit.entries[0].publishedAt.toISOString()), { count: 0 });
    const older = await news.list(cai.id, { before: cursor(visit.entries[0]), since: visit.since.toISOString() });
    assert.deepEqual(older.entries.map((e) => [e.title, e.isNew]), [['First', true]]);
    assert.ok((await news.list(cai.id, {})).entries.every((e) => !e.isNew));
    await news.seen(cai.id, '2026-12-01T00:00:00.000Z');
    assert.equal(await count(cai), 0, 'a visit never moves back');
    await news.seen(cai.id, '2999-01-01T00:00:00.000Z');
    await new Promise((resolve) => setTimeout(resolve, 20));
    const late = await write(ana, a, 'Late');
    assert.equal(await count(cai), 1);
    await news.seen(cai.id, late.publishedAt.toISOString());
    assert.equal(await count(cai), 0, 'the date of the newest entry is enough, to the millisecond');

    // Pages do not skip or repeat entries of the same moment.
    const same = [];
    for (let i = 0; i < 5; i += 1) same.push(await write(bia, b, `Same ${i}`));
    for (const entry of same) await at(entry.id, '2026-12-31T11:00:00.000Z');
    const seen = [];
    for (let before, more = true; more; ) {
      const page = await news.list(bia.id, { limit: 2, before });
      seen.push(...page.entries.map((e) => e.id));
      before = cursor(page.entries.at(-1));
      more = page.more;
    }
    assert.equal(seen.length, 6);
    assert.equal(new Set(seen).size, 6);

    // A date that is in no calendar is refused before it reaches the database.
    for (const day of ['2027-02-30', '2027-04-31', '2027-02-29']) {
      await refused(news.list(bia.id, { before: `${day}T00:00:00Z_${uuid()}` }), 'ERR-ARC-VAL-01');
    }
    const problems = (before) => validateSync(Object.assign(new ListNewsDto(), { before })).length;
    assert.deepEqual([problems(`0000-01-01T00:00:00Z_${uuid()}`), problems(cursor(late))], [1, 0]);

    // Changing an entry: its writer and administrators.
    await refused(news.update(cai.id, first.id, { title: 'x' }), 'ERR-ARC-NEWS-02');
    await refused(news.takeDown(cai.id, first.id), 'ERR-ARC-NEWS-02');
    const edited = await news.update(ana.id, first.id, { title: 'First, better' });
    assert.deepEqual([edited.title, edited.body, edited.publishedAt.toISOString()], ['First, better', 'Text', '2026-12-30T10:00:00.123Z']);
    assert.ok(edited.editedAt);
    await news.update(admin.id, first.id, { body: 'By the administrator' });
    await news.takeDown(ana.id, second.id);
    assert.deepEqual(await titles(cai), ['Late', 'First, better']);
    assert.deepEqual(await titles(ana), ['Late', 'First, better']);
    await news.putBack(ana.id, second.id);
    assert.deepEqual(await titles(cai), ['Late', 'Second', 'First, better']);

    // Input, and the same notice sent twice.
    for (const wrong of [{ title: ' ' }, { body: '' }, { title: 'x'.repeat(121) }, { body: 'x'.repeat(2001) }]) {
      await refused(write(ana, a, 'T', wrong), 'ERR-ARC-VAL-01');
    }
    const id = uuid();
    const once = await write(ana, a, 'Once', { id });
    assert.equal((await write(ana, a, 'Once', { id })).id, once.id);
    assert.equal((await titles(ana)).filter((title) => title === 'Once').length, 1);
    await refused(write(cai, a, 'Stolen', { id }), 'ERR-ARC-NEWS-01');

    // The phone: an important notice only, everyone who can open the project, never its writer.
    assert.deepEqual(await taken(), []);
    const loud = await write(ana, a, 'Server stops at 18:00', { important: true, body: 'y'.repeat(300) });
    const got = await taken();
    assert.deepEqual(got.map((p) => p.to).sort(), [admin.id, cai.id].sort());
    assert.deepEqual([got[0].kind, got[0].title, got[0].url, got[0].body.length], ['news', 'Server stops at 18:00', '/news', 180]);
    const retry = uuid();
    await write(ana, a, 'Retry', { important: true, id: retry });
    await write(ana, a, 'Retry', { important: true, id: retry });
    assert.equal((await taken()).length, 2, 'the same notice sent twice is one message each');
    await news.update(ana.id, loud.id, { title: 'Server stops at 19:00' });
    await news.takeDown(ana.id, loud.id);
    await news.putBack(ana.id, loud.id);
    assert.deepEqual(await taken(), []);
    push.broken = true;
    const kept = await write(ana, a, 'Push is down', { important: true });
    await taken();
    push.broken = false;
    assert.ok((await titles(cai)).includes(kept.title));

    await changes({ db, repo, org, access, news, titles, admin, ana, cai, project });

    assert.deepEqual(await taken(), [], 'a change sends no message');

    await migration.down(runner);
    const left = await db.query(`SELECT 1 FROM information_schema.tables WHERE table_name LIKE 'news_%'`);
    assert.equal(left.length, 0);
    console.log('news: ok');
  } finally {
    await runner.release();
    await db.destroy();
  }
});
