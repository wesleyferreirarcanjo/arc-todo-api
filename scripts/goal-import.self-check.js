const assert = require('node:assert/strict');
const { randomUUID: uuid } = require('node:crypto');
const { DataSource } = require('typeorm');
const { withCluster } = require('./pg-cluster');
const { entities } = require('../dist/database/database.config');
const { GoalImports1790902154000 } = require('../dist/migrations/1790902154000-GoalImports');
const { GoalImport, GoalImportItem } = require('../dist/goals/import/goal-import.entity');
const { GoalImportService, UNCLEAR_MAX } = require('../dist/goals/import/goal-import.service');
const { ProjectAccessService } = require('../dist/projects/project-access.service');
const { User } = require('../dist/users/user.entity');
const { ProjectMember } = require('../dist/projects/project-member.entity');
const { Project } = require('../dist/projects/project.entity');
const { Organization } = require('../dist/organizations/organization.entity');

const GOAL_COLUMNS = [
  'goal_stage', 'goal_place', 'goal_size', 'goal_objective', 'goal_limits', 'goal_suggestion', 'stopped',
];

withCluster(async (options) => {
  const db = await new DataSource({
    ...options,
    entities: entities.filter((entity) => entity !== GoalImport && entity !== GoalImportItem),
    synchronize: true,
  }).initialize();
  const runner = db.createQueryRunner();
  try {
    const migration = new GoalImports1790902154000();
    await migration.up(runner);

    // Inserts a row, filling required columns the check does not care about.
    const insert = async (table, values) => {
      const columns = await db.query(
        `SELECT column_name AS name, data_type AS type, udt_name AS udt FROM information_schema.columns
         WHERE table_name = $1 AND is_nullable = 'NO' AND column_default IS NULL`,
        [table],
      );
      for (const { name, type, udt } of columns) {
        if (name in values) continue;
        if (type === 'uuid') values[name] = uuid();
        else if (type === 'USER-DEFINED') {
          values[name] = (await db.query(`SELECT unnest(enum_range(NULL::${udt}))::text AS v LIMIT 1`))[0].v;
        } else if (type.startsWith('timestamp') || type === 'date') values[name] = new Date();
        else if (type === 'integer' || type === 'bigint') values[name] = 1;
        else if (type === 'boolean') values[name] = false;
        else if (type === 'jsonb') values[name] = '{}';
        else values[name] = uuid().slice(0, 8);
      }
      const keys = Object.keys(values);
      const [row] = await db.query(
        `INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`)}) RETURNING *`,
        keys.map((key) => values[key]),
      );
      return row;
    };

    const userRepo = db.getRepository(User);
    const boss = await userRepo.save(userRepo.create({ username: 'boss', passwordHash: 'x', isAdmin: true }));
    const other = await userRepo.save(userRepo.create({ username: 'other', passwordHash: 'x', isAdmin: false }));
    const org = await db.getRepository(Organization).save({ name: 'Org', slug: 'org' });
    const project = await db.getRepository(Project).save({ organizationId: org.id, name: 'One', acronym: 'one' });
    const quiet = await db.getRepository(Project).save({ organizationId: org.id, name: 'Two', acronym: 'two' });
    const access = new ProjectAccessService(
      userRepo,
      db.getRepository(ProjectMember),
      db.getRepository(Project),
      db.getRepository(Organization),
    );
    const service = new GoalImportService(db, access);

    let number = 0;
    const card = async (over = {}) => {
      number += 1;
      const archived = over.archived_in_cycle_id;
      const status = over.status ?? 'todo';
      // What the earlier migration left: the stage follows the status, everything else is empty.
      const goalStage = status === 'done' ? 'done' : status === 'todo' ? 'backlog' : 'running';
      const row = await insert('tasks', {
        title: `Card ${number}`,
        task_number: number,
        project_id: project.id,
        status,
        criticity: 'medium',
        goal_stage: goalStage,
        updated_at: '2020-01-02T03:04:05Z',
        ...over,
      });
      if (archived) {
        await insert('board_cycle_history_entries', {
          cycle_id: archived, task_id: row.id, project_id: over.project_id ?? project.id,
        });
      }
      return row.id;
    };
    // Cycles are only needed for the history rows.
    const cycle = (await insert('board_cycles', { project_id: project.id, organization_id: org.id })).id;

    const body = (name) =>
      `## Overview\r\nMake ${name} work, com acentuação.\r\n\r\n## Scope\r\n- Excluded: dates.\r\n\r\n## Acceptance Criteria\r\n- ${name} opens\r\n- ${name} saves`;
    const todo = await card({ business_description: body('lists'), plan_code_description: 'Plan' });
    const discuss = await card({ title: 'Discuss colours', description: 'Which colour?' });
    const doing = await card({ status: 'in_progress', business_description: body('search') });
    const jobDone = await card({ status: 'done', parent_task_id: doing });
    const jobOpen = await card({ parent_task_id: doing });
    const jobDoing = await card({ status: 'in_progress', parent_task_id: doing });
    const dev = await card({ status: 'dev_test', test_description: '- [ ] Open\n- [ ] Save', qa_checklist_state: '{"checkedItemIds":["item-0"]}' });
    const qa = await card({ status: 'qa_test', is_bug: true, bug_reason: 'It crashes' });
    const done = await card({ status: 'done', business_description: body('export') });
    const lost = await card({ parent_task_id: done, title: 'Forgotten job' });
    const oldDone = await card({ status: 'done', archived_in_cycle_id: cycle, business_description: body('print') });
    const oldTodo = await card({ status: 'in_progress', archived_in_cycle_id: cycle });
    const later = await card({ business_description: body('mail') });
    const kept = await card({ goal_stage: 'ready', goal_objective: 'Written by a person' });
    await card({ project_id: quiet.id, status: 'in_progress', business_description: body('quiet') });

    const half = await card({ business_description: body('import') });
    await card({ status: 'done', parent_task_id: half });
    await card({ parent_task_id: half });

    // a goal made in the new system, between two agents: it is not an old card
    const native = await card({ status: 'in_progress', goal_objective: 'New goal' });
    await insert('goal_lines', { task_id: native, position: 0, text: 'It works', source: 'goal', done: false });

    for (const taskId of [doing, done]) {
      await insert('task_comments', { task_id: taskId, created_by_id: boss.id });
      await insert('task_history_entries', { task_id: taskId, changed_by_id: boss.id });
    }
    await insert('task_evidence', { task_id: oldDone, uploaded_by_id: boss.id });
    await insert('project_products', { project_id: project.id, map_id: 'web', name: 'Web' });
    const record = (id, kind, parent_id, title) =>
      insert('project_product_records', { project_id: project.id, map_id: 'web', id, kind, parent_id, title });
    await record('board', 'module', null, 'Board');
    await record('cards', 'feature', 'board', 'Cards');
    await record('page', 'page', 'board', 'Page');

    // Every row of every table, to prove what did not change.
    const tables = (
      await db.query(`SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public' ORDER BY 1`)
    ).map((row) => row.t);
    const snapshot = async (skip = []) => {
      const all = {};
      for (const table of tables.filter((t) => !skip.includes(t))) {
        all[table] = await db.query(`SELECT to_jsonb(t)::text AS row FROM ${table} t ORDER BY 1`);
      }
      return all;
    };
    const tasks = async () =>
      new Map((await db.query('SELECT to_jsonb(t) AS row FROM tasks t')).map(({ row }) => [row.id, row]));
    const outside = (rows) =>
      [...rows.values()]
        .map((row) => Object.fromEntries(Object.entries(row).filter(([key]) => !GOAL_COLUMNS.includes(key))))
        .sort((a, b) => a.id.localeCompare(b.id));
    const of = async (taskId) => ({
      ...(await tasks()).get(taskId),
      lines: await db.query('SELECT text, done, source FROM goal_lines WHERE task_id = $1 ORDER BY position', [taskId]),
      notes: await db.query('SELECT kind, agent, body FROM goal_notes WHERE task_id = $1', [taskId]),
    });

    // only an admin, only the project's own organization
    await assert.rejects(service.preview(other.id, org.id, project.id), /administrator|admin/i);
    await assert.rejects(service.run(boss.id, uuid(), project.id), /roject/);

    const start = await snapshot();
    const preview = await service.preview(boss.id, org.id, project.id);
    assert.deepEqual(await snapshot(), start, 'preview wrote something');
    assert.equal(preview.cards, 18);
    assert.equal(preview.cards, preview.goals + preview.jobs);
    assert.deepEqual([preview.goals, preview.jobs, preview.archived], [12, 6, 2]);
    assert.equal(Object.values(preview.byStage).reduce((a, b) => a + b, 0), 18);
    assert.equal(preview.waitingForCheck, 2);
    assert.equal(preview.deletedPictures, 1);
    assert.equal(preview.systems, 2);
    const whyOf = (report, taskId) => report.unclear.find((entry) => entry.taskId === taskId)?.why ?? '';
    assert.match(whyOf(preview, lost), /Open job in the finished goal #one-9/i);
    assert.match(whyOf(preview, done), /Open job in a finished goal/);
    assert.equal(preview.unclear.length, preview.unclearTotal);
    assert.ok(preview.unclear.every((entry) => entry.displayId && entry.title && entry.why));

    // the old board keeps working between the preview and the run
    await db.query(`UPDATE tasks SET status = 'in_progress', goal_stage = 'running' WHERE id = $1`, [later]);
    const moved = await snapshot();
    const movedTasks = await tasks();

    const first = await service.run(boss.id, org.id, project.id);
    assert.ok(first.importId);
    assert.deepEqual(outside(await tasks()), outside(movedTasks), 'something outside the goal fields changed');
    const untouched = ['tasks', 'goal_lines', 'goal_notes', 'goal_imports', 'goal_import_items', 'project_systems'];
    assert.deepEqual(await snapshot(untouched), Object.fromEntries(
      Object.entries(moved).filter(([table]) => !untouched.includes(table)),
    ));
    for (const [id, row] of await tasks()) {
      if (row.project_id === quiet.id) assert.deepEqual(row, movedTasks.get(id), 'other project changed');
      assert.equal(row.held_by_run_id, null);
    }

    // a card in the middle of work can be continued
    const running = await of(doing);
    assert.deepEqual([running.goal_stage, running.stopped], ['running', true]);
    assert.deepEqual(running.lines.map((l) => [l.done, l.source]), [[false, 'import'], [false, 'import']]);
    assert.equal(running.notes.length, 1);
    assert.deepEqual([running.notes[0].kind, running.notes[0].agent], ['handoff', 'import']);
    assert.match(running.notes[0].body.done, /#4 Card 4/);
    assert.match(running.notes[0].body.next, /#5 Card 5/);
    assert.match(running.notes[0].body.next, /#6 Card 6 \(in progress\)/);
    assert.deepEqual(
      (await Promise.all([jobDone, jobOpen, jobDoing].map(of))).map((job) => job.goal_stage),
      ['done', 'backlog', 'running'],
    );
    assert.match(whyOf(preview, half), /Work already started in a To Do card/);
    const ready = await of(half);
    assert.deepEqual([ready.goal_stage, ready.status, ready.goal_place, ready.stopped], ['ready', 'todo', null, false]);
    assert.equal(ready.notes.length, 1);
    assert.deepEqual([(await of(native)).stopped, (await of(native)).notes], [false, []]);
    assert.equal((await of(later)).goal_stage, 'running', 'the change made after the preview was lost');
    assert.equal((await of(later)).notes.length, 1);
    assert.deepEqual((await of(dev)).lines.map((l) => [l.text, l.done]), [['Open', true], ['Save', false]]);
    assert.match((await of(qa)).notes[0].body.next, /Bug: It crashes/);
    assert.deepEqual([(await of(todo)).goal_place, (await of(todo)).goal_size], ['new', 'small']);
    assert.equal((await of(discuss)).goal_stage, 'discuss');
    assert.equal((await of(oldTodo)).goal_stage, 'done');
    assert.equal((await of(oldDone)).goal_objective, 'Make print work, com acentuação.');
    assert.deepEqual([(await of(kept)).goal_stage, (await of(kept)).goal_objective], ['ready', 'Written by a person']);
    assert.equal(first.changed, (await db.query('SELECT count(*)::int AS n FROM goal_import_items'))[0].n);
    const systems = () => db.query('SELECT name, parent_id IS NULL AS top, map_id, record_id FROM project_systems ORDER BY name');
    assert.deepEqual(await systems(), [
      { name: 'Board', top: true, map_id: 'web', record_id: 'board' },
      { name: 'Cards', top: false, map_id: 'web', record_id: 'cards' },
    ]);

    // a second run changes nothing
    const once = await snapshot();
    const second = await service.run(boss.id, org.id, project.id);
    assert.deepEqual([second.changed, second.systems, second.importId], [0, 0, null]);
    assert.deepEqual(await snapshot(), once);

    // undo puts every goal field back
    const imports = ['goal_imports', 'goal_import_items'];
    assert.deepEqual(await service.undo(boss.id, org.id, project.id, first.importId), {
      restored: first.changed,
      kept: 0,
    });
    assert.deepEqual(await snapshot(imports), Object.fromEntries(
      Object.entries(moved).filter(([table]) => !imports.includes(table)),
    ));
    await assert.rejects(service.undo(boss.id, org.id, project.id, first.importId), /already undone/);
    await assert.rejects(service.undo(boss.id, org.id, quiet.id, first.importId), /not in this project/);

    // cards worked on since the import keep everything, also over another run
    const again = await service.run(boss.id, org.id, project.id);
    assert.equal(again.changed, first.changed);
    await db.query(`UPDATE tasks SET stopped = false WHERE id = $1`, [doing]);
    await db.query(`UPDATE goal_lines SET text = 'Edited' WHERE task_id = $1 AND position = 0`, [done]);
    await db.query(`UPDATE goal_notes SET body = '{"done":"x","next":"y"}' WHERE task_id = $1`, [qa]);
    await insert('goal_notes', { task_id: dev, kind: 'step', body: '{}' });
    await db.query(`UPDATE project_systems SET about = 'Mine' WHERE record_id = 'cards'`);
    assert.deepEqual(await service.undo(boss.id, org.id, project.id, again.importId), {
      restored: again.changed - 4,
      kept: 4,
    });
    assert.equal((await of(doing)).lines.length, 2);
    assert.equal((await of(done)).lines.length, 2);
    assert.equal((await of(qa)).notes.length, 1);
    assert.equal((await of(todo)).lines.length, 0);
    assert.deepEqual((await systems()).map((s) => s.name), ['Board', 'Cards']);
    const third = await service.run(boss.id, org.id, project.id);
    assert.equal(third.changed, again.changed - 4);
    assert.equal((await of(doing)).stopped, false, 'a resumed card was stopped again');
    assert.equal((await of(doing)).notes.length, 1);

    // thousands of cards: paged, and the list of unclear cards is cut with its total kept
    await db.query(
      `INSERT INTO tasks (id, title, task_number, project_id, status, criticity, goal_stage)
       SELECT gen_random_uuid(), 'Bulk ' || n, 100 + n, $1, 'todo', 'medium', 'backlog' FROM generate_series(1, 1500) n`,
      [project.id],
    );
    const big = await service.run(boss.id, org.id, project.id);
    assert.equal(big.cards, 1518);
    assert.equal(big.changed, 1500);
    assert.equal(big.unclear.length, UNCLEAR_MAX);
    assert.ok(big.unclearTotal > 1500);

    await migration.down(runner);
    console.log('goal import run: ok');
  } finally {
    await runner.release();
    await db.destroy();
  }
}).catch((error) => {
  console.error(error);
  process.exit(1);
});
