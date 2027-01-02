// The person answers revision 1, the AI saves revision 2 with one question changed.
const assert = require('node:assert/strict');
const { randomUUID: uuid } = require('node:crypto');
const { DataSource } = require('typeorm');
const { withCluster } = require('./pg-cluster');
const { DiscussionsService } = require('../dist/discussions/discussions.service');
const { Discussions1790902149000 } = require('../dist/migrations/1790902149000-Discussions');
const { DiscussionPages1790902157000 } = require('../dist/migrations/1790902157000-DiscussionPages');
const { Ideas1790902171000 } = require('../dist/migrations/1790902171000-Ideas');
const { ProjectSystem } = require('../dist/goals/project-system.entity');
const { entities } = require('../dist/database/database.config');

const choice = (id, question) => ({
  id,
  kind: 'choice',
  question,
  options: [{ id: 'yes', label: 'Yes', recommended: true }, { id: 'no', label: 'No' }],
});

withCluster(async (options) => {
  const db = await new DataSource({ ...options, entities }).initialize();
  const runner = db.createQueryRunner();
  try {
    for (const sql of [
      'CREATE TABLE projects (id uuid PRIMARY KEY)',
      'CREATE TABLE users (id uuid PRIMARY KEY)',
      `CREATE TABLE tasks (id uuid PRIMARY KEY, project_id uuid NOT NULL, task_number int, title text,
        parent_task_id uuid, archived_in_cycle_id uuid, goal_stage text NOT NULL DEFAULT 'discuss')`,
      `CREATE TABLE project_systems (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), project_id uuid NOT NULL,
        parent_id uuid, name text NOT NULL, about text, shared boolean NOT NULL DEFAULT false,
        sort_order int NOT NULL DEFAULT 0, map_id text, record_id text)`,
    ]) await db.query(sql);
    const [org, projectId, user] = [uuid(), uuid(), uuid()];
    await db.query('INSERT INTO projects VALUES ($1)', [projectId]);
    await db.query('INSERT INTO users VALUES ($1)', [user]);
    await new Discussions1790902149000().up(runner);
    await new DiscussionPages1790902157000().up(runner);
    // A page reads which ideas it belongs to.
    await new Ideas1790902171000().up(runner);
    const system = await db.getRepository(ProjectSystem).save({ projectId, name: 'Calendar' });

    const goal = uuid();
    await db.query(`INSERT INTO tasks VALUES ($1, $2, 7, 'Repeat posts')`, [goal, projectId]);

    const project = { name: 'Post', acronym: 'pos', goalsSince: new Date() };
    const told = [];
    const access = {
      findOne: async () => project,
      assertProjectAccess: async () => ({ ...project, organizationId: org }),
    };
    const service = new DiscussionsService(db, access, access, { idea() {}, goal: (_project, id) => told.push(id) });
    const code = (expected) => (err) => {
      if (!err.getResponse) throw err;
      return err.getResponse().code === expected;
    };

    const made = await service.create(user, org, projectId, {
      title: 'Plan',
      blocks: [choice('a', 'First?'), choice('b', 'Second?')],
      system: 'calendar',
      goal_ids: [goal],
    });
    assert.equal(made.revision, 1);
    assert.equal(made.system_id, system.id);
    // The pasted text says where it comes from, also when the page is read by id alone.
    const head = `Page: Plan\nPage id: ${made.id} (version 1)\nProject: Post (pos)\nSystem: Calendar\nGoals:\n- #pos-7 Repeat posts\n`;
    assert.ok(made.copy_text.includes(head));
    assert.ok((await service.findById(user, made.id)).copy_text.includes(head));

    // Two answers at the same moment both stay.
    await Promise.all(
      ['a', 'b'].map((block) =>
        service.answer(user, org, projectId, made.id, { [block]: { value: 'yes' } }),
      ),
    );
    const answered = await service.findById(user, made.id);
    assert.deepEqual(Object.keys(answered.answers).sort(), ['a', 'b']);
    assert.equal(answered.state, 'answered');

    // Every answer tells the boards; a page of a step tells the card of its module, and a done goal stays quiet.
    assert.deepEqual(told.splice(0), [goal, goal, goal]);
    const step = uuid();
    await db.query(`INSERT INTO tasks VALUES ($1, $2, 8, 'Step', $3)`, [step, projectId, goal]);
    await service.create(user, org, projectId, { title: 'Of a step', blocks: [choice('a', 'x?')], goal_ids: [step] }).then((p) => db.query('DELETE FROM project_discussions WHERE id=$1', [p.id]));
    assert.deepEqual(told.splice(0), [goal]);
    await db.query(`UPDATE tasks SET goal_stage='done' WHERE id=$1`, [goal]);
    await service.answer(user, org, projectId, made.id, { a: { value: 'yes' } });
    assert.deepEqual(told, []);

    const blocks = [choice('a', 'First?'), choice('b', 'Second, asked again?'), choice('c', 'New?')];
    const saved = await service.update(user, org, projectId, made.id, { base_revision: 1, blocks });
    assert.equal(saved.revision, 2);
    assert.equal(saved.state, 'open');
    assert.deepEqual([saved.answers.a.value, saved.answers.a.revision], ['yes', 1]);
    assert.equal(saved.answers.b.stale, true);
    assert.equal(saved.answers.b.value, 'yes');
    assert.deepEqual(saved.summary.stale.map((s) => s.block_id), ['b']);
    assert.deepEqual(saved.summary.open.map((s) => s.block_id), ['b', 'c']);
    assert.match(saved.copy_text, /ask me again\n- Second, asked again\? \[b\] \(earlier answer: Yes\)/);

    await assert.rejects(
      service.update(user, org, projectId, made.id, { base_revision: 1, title: 'Late' }),
      (err) => code('ERR-ARC-DISC-02')(err) && err.getStatus() === 409 && err.getResponse().revision === 2,
    );
    await assert.rejects(
      service.answer(user, org, projectId, made.id, { zz: { value: 'yes' } }),
      code('ERR-ARC-DISC-03'),
    );
    await assert.rejects(service.create(user, org, projectId, { title: 'x', blocks, goal_ids: [uuid()] }), code('ERR-ARC-DISC-03'));
    await assert.rejects(service.findOne(user, org, projectId, uuid()), code('ERR-ARC-DISC-01'));
    const after = await service.findOne(user, org, projectId, made.id);
    assert.equal(after.title, 'Plan');
    assert.equal(after.revision, 2);
    assert.equal((await service.findAll(user, org, projectId)).length, 1);

    // The talk goes on: a next page keeps the earlier ones, their answers, the goals and the system.
    const next = await service.create(user, org, projectId, { title: 'Details', blocks: [choice('a', 'Which color?')], follows: made.id });
    assert.deepEqual([next.task_ids, next.system_id, next.answers], [[goal], system.id, {}]);
    const third = await service.create(user, org, projectId, { title: 'Last', blocks, follows: made.id, goal_ids: [] });
    assert.deepEqual(third.task_ids, []);
    assert.deepEqual(third.pages.map((p) => p.title), ['Plan', 'Details', 'Last']);
    assert.match(next.copy_text, /\nPage 2 of 2 of this discussion\n/);
    assert.equal(after.pages.length, 1);
    assert.ok(!/ of this discussion/.test(after.copy_text));
    // Going back and changing an answer is told to the AI from every page.
    assert.ok(third.pages.every((p) => !p.changed));
    await service.answer(user, org, projectId, made.id, { a: { value: 'no' } });
    // The time of a choice: a comment on it does not make it newer.
    const at = async () => (await service.findById(user, made.id)).answers.a.at;
    const chosen = await at();
    await service.answer(user, org, projectId, made.id, { a: { value: 'no', comment: 'sure' } });
    assert.ok(chosen && (await at()) === chosen);
    const last = await service.findById(user, third.id);
    assert.deepEqual(last.pages.map((p) => !!p.changed), [true, false, false]);
    assert.ok(last.copy_text.includes(`read it again: Plan (${made.id})`));
    assert.equal(last.answers.a, undefined);
    await assert.rejects(service.create(user, org, projectId, { title: 'x', blocks, follows: uuid() }), code('ERR-ARC-DISC-01'));
    await new Ideas1790902171000().down(runner);
    await new DiscussionPages1790902157000().down(runner);
    await new Discussions1790902149000().down(runner);
    console.log('discussions self-check ok');
  } finally {
    await runner.release();
    await db.destroy();
  }
}).catch((err) => {
  console.error(err);
  process.exit(1);
});
