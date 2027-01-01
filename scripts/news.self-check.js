// News against a real database: who reads what, what counts as new, and who may change an entry.
const assert = require('node:assert/strict');
const { randomUUID: uuid } = require('node:crypto');
const { DataSource } = require('typeorm');
const { withCluster } = require('./pg-cluster');
const { entities } = require('../dist/database/database.config');
const { News1790902160000 } = require('../dist/migrations/1790902160000-News');
const { NewsService } = require('../dist/news/news.service');
const { ProjectAccessService } = require('../dist/projects/project-access.service');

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
    const news = new NewsService(db, access);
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
    const older = await news.list(cai.id, { before: visit.entries[0].id, since: visit.since.toISOString() });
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
      before = page.entries.at(-1).id;
      more = page.more;
    }
    assert.equal(seen.length, 6);
    assert.equal(new Set(seen).size, 6);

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

    await migration.down(runner);
    const left = await db.query(`SELECT 1 FROM information_schema.tables WHERE table_name LIKE 'news_%'`);
    assert.equal(left.length, 0);
    console.log('news: ok');
  } finally {
    await runner.release();
    await db.destroy();
  }
});
