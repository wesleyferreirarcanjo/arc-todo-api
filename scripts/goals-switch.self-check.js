// The switch of one project, on a throwaway database: over to goals, back, over again.
const assert = require('node:assert/strict');
const { randomUUID: uuid } = require('node:crypto');
const { DataSource } = require('typeorm');
const { withCluster } = require('./pg-cluster');
const { entities } = require('../dist/database/database.config');
const { GoalImports1790902154000 } = require('../dist/migrations/1790902154000-GoalImports');
const { ProjectGoalsSince1790902155000 } = require('../dist/migrations/1790902155000-ProjectGoalsSince');
const { GoalImport, GoalImportItem } = require('../dist/goals/import/goal-import.entity');
const { GoalImportService } = require('../dist/goals/import/goal-import.service');
const { GoalsService } = require('../dist/goals/goals.service');
const { cardUrl } = require('../dist/goals/goal-address.util');
const { stageAfterStatus } = require('../dist/goals/goal-stage.util');
const { BoardCyclesService } = require('../dist/board-cycles/board-cycles.service');
const { TasksService } = require('../dist/tasks/tasks.service');
const { ProjectAccessService } = require('../dist/projects/project-access.service');
const { User } = require('../dist/users/user.entity');
const { ProjectMember } = require('../dist/projects/project-member.entity');
const { Project } = require('../dist/projects/project.entity');
const { Organization } = require('../dist/organizations/organization.entity');
const { Task } = require('../dist/tasks/task.entity');

withCluster(async (options) => {
  const db = await new DataSource({
    ...options,
    entities: entities.filter((entity) => entity !== GoalImport && entity !== GoalImportItem),
    synchronize: true,
  }).initialize();
  const runner = db.createQueryRunner();
  try {
    await db.query('ALTER TABLE projects DROP goals_since');
    await new ProjectGoalsSince1790902155000().up(runner);
    await new GoalImports1790902154000().up(runner);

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
    const access = new ProjectAccessService(
      userRepo,
      db.getRepository(ProjectMember),
      db.getRepository(Project),
      db.getRepository(Organization),
    );
    const imports = new GoalImportService(db, access);
    const goals = new GoalsService(
      db,
      {
        findOne: (userId, orgId, projectId) => access.assertProjectAccess(userId, projectId),
        findByAcronym: (acronym) => db.getRepository(Project).findOneBy({ acronym }),
      },
      access,
      {
        guardManualDone: async () => {},
        completeAllSubtasks: (id, repository) => TasksService.prototype.completeAllSubtasks.call({}, id, repository),
      },
      { removeTaskFromAllQueues: async () => {} },
      { record: () => {} },
    );

    let number = 0;
    const card = async (over = {}) => {
      number += 1;
      const status = over.status ?? 'todo';
      return (
        await insert('tasks', {
          title: `Card ${number}`,
          task_number: number,
          project_id: project.id,
          status,
          criticity: 'medium',
          goal_stage: status === 'done' ? 'done' : status === 'todo' ? 'backlog' : 'running',
          updated_at: '2020-01-02T03:04:05Z',
          ...over,
        })
      ).id;
    };
    const cycle = await insert('board_cycles', {
      project_id: project.id, organization_id: org.id, status: 'active', start_date: '2026-01-01', end_date: '2026-01-07',
    });
    const body = '## Overview\nMake it work.\n\n## Acceptance Criteria\n- It opens';

    const todo = await card({ business_description: body });
    await card({ title: 'Discuss colours' });
    const doing = await card({ status: 'in_progress', business_description: body });
    const jobDone = await card({ status: 'done', parent_task_id: doing });
    const jobHeld = await card({ status: 'in_progress', parent_task_id: doing });
    const dev = await card({ status: 'dev_test' });
    await card({ status: 'qa_test', is_bug: true, bug_reason: 'It crashes' });
    const done = await card({ status: 'done', business_description: body });
    const archived = await card({ status: 'done', title: 'Old print', archived_in_cycle_id: cycle.id });
    await db.query(`UPDATE tasks SET held_until = now() + interval '1 hour' WHERE id = $1`, [jobHeld]);

    const row = async (id) => (await db.query('SELECT * FROM tasks WHERE id = $1', [id]))[0];
    const why = (state, id) => state.missing.find((entry) => entry.taskId === id)?.why;
    const state = () => imports.switchState(boss.id, org.id, project.id);
    const on = () => imports.switchOn(boss.id, org.id, project.id);
    const since = async () => (await db.query('SELECT goals_since FROM projects WHERE id = $1', [project.id]))[0].goals_since;
    /** What the old board writes (TasksService.update). */
    const oldMove = async (id, status) => {
      const current = await row(id);
      await db.query('UPDATE tasks SET status = $2, goal_stage = $3 WHERE id = $1', [
        id, status, stageAfterStatus(current.goal_stage, status),
      ]);
    };

    // only an admin
    await assert.rejects(imports.switchOn(other.id, org.id, project.id), /administrator|admin/i);

    // before the import nothing is over
    let now = await state();
    assert.equal(now.goalsSince, null);
    assert.equal(now.cardsBefore, 6);
    assert.equal(why(now, todo), 'Not brought over yet');
    assert.ok(now.toBring > 0 && now.importId === null);
    await assert.rejects(on(), /not in Goals yet/);

    const first = await imports.run(boss.id, org.id, project.id);

    // a held job
    now = await state();
    assert.deepEqual(now.missing.map((m) => [m.taskId, m.why]), [[jobHeld, 'An agent is working on it']]);
    assert.equal(now.importId, first.importId);
    await assert.rejects(on(), /not in Goals yet/);
    await db.query('UPDATE tasks SET held_until = NULL WHERE id = $1', [jobHeld]);
    // left by the first run because it was held: brought now that the agent let go
    assert.equal(why(await state(), jobHeld), 'Not brought over yet');
    assert.equal((await imports.run(boss.id, org.id, project.id)).changed, 1);

    // a card whose stage was never written
    await db.query(`UPDATE tasks SET goal_stage = 'backlog' WHERE id = $1`, [dev]);
    now = await state();
    assert.equal(why(now, dev), 'The old board and Goals show a different state');
    assert.equal(now.goalsAfter, now.cardsBefore - 1);
    await assert.rejects(on(), /not in Goals yet/);
    await db.query(`UPDATE tasks SET goal_stage = 'running' WHERE id = $1`, [dev]);

    // open jobs that the goals board would not show
    const lost = await card({ parent_task_id: done });
    const deep = await card({ parent_task_id: jobDone });
    now = await state();
    assert.match(why(now, lost), /Would not be seen/);
    assert.match(why(now, deep), /Would not be seen/);
    await db.query('DELETE FROM tasks WHERE id = ANY($1)', [[lost, deep]]);

    // over, with equal counts, and nothing else of the project changed
    const projectRow = async () =>
      (await db.query(`SELECT to_jsonb(p) - 'goals_since' AS p FROM projects p WHERE id = $1`, [project.id]))[0].p;
    const beforeProject = await projectRow();
    assert.deepEqual(await on(), { cardsBefore: 6, goalsAfter: 6 });
    const switched = await since();
    assert.ok(switched);
    assert.deepEqual(await on(), { cardsBefore: 6, goalsAfter: 6 });
    assert.deepEqual(await since(), switched);
    assert.deepEqual(await projectRow(), beforeProject);
    assert.equal((await goals.projectStates(boss.id))[0].goalsSince.getTime(), switched.getTime());

    await assert.rejects(imports.undo(boss.id, org.id, project.id, first.importId), /old board before/);
    assert.equal((await goals.projectStates(boss.id))[0].broughtOver, true);

    // old addresses
    const to = async (ref) => {
      const found = await goals.address(boss.id, ref);
      return [found.goalDisplayId, found.jobId];
    };
    assert.deepEqual(await to(doing), ['#one-3', null]);
    assert.deepEqual(await to('one-3'), ['#one-3', null]);
    assert.deepEqual(await to(jobHeld), ['#one-3', jobHeld]);
    await assert.rejects(goals.address(boss.id, uuid()), /not available/);
    await assert.rejects(goals.address(boss.id, 'one-999'), /not available/);
    await assert.rejects(goals.address(boss.id, 'nonsense'), /not available/);
    await assert.rejects(goals.address(other.id, doing), /not available|access|permission/i);
    assert.equal(await cardUrl(db, doing), '/goals?goal=one-3');
    assert.equal(await cardUrl(db, jobHeld), `/goals?goal=one-3&job=${jobHeld}`);

    // work in goals
    const save = (items) => goals.save(boss.id, org.id, project.id, items);
    await save([{ id: todo, stage: 'running' }]);
    await save([{ id: doing, stage: 'done' }]);

    // back: the old board shows the changes in the right columns
    await imports.switchOff(boss.id, org.id, project.id);
    assert.equal(await since(), null);
    assert.equal(await cardUrl(db, doing), `/board?task=${doing}`);
    assert.deepEqual(
      await Promise.all([todo, doing, jobDone, jobHeld].map(async (id) => (await row(id)).status)),
      ['in_progress', 'done', 'done', 'done'],
    );

    // changes on the old board while it is off
    await oldMove(todo, 'done');
    await oldMove(done, 'todo');
    const late = await card({ status: 'in_progress', business_description: body });
    now = await state();
    assert.deepEqual(now.missing.map((m) => [m.taskId, m.why]), [[late, 'Not brought over yet']]);
    await assert.rejects(on(), /not in Goals yet/);

    // over again: only the new card is brought, nothing twice
    const counts = async () =>
      (await db.query(
        `SELECT (SELECT count(*)::int FROM goal_lines) AS lines, (SELECT count(*)::int FROM goal_notes) AS notes,
           (SELECT count(*)::int FROM tasks) AS cards`,
      ))[0];
    const before = await counts();
    assert.equal((await imports.run(boss.id, org.id, project.id)).changed, 1);
    assert.equal((await imports.run(boss.id, org.id, project.id)).changed, 0);
    assert.deepEqual(await counts(), { lines: before.lines + 1, notes: before.notes + 1, cards: before.cards });
    const again = await on();
    assert.equal(again.cardsBefore, again.goalsAfter);
    assert.deepEqual([(await row(todo)).goal_stage, (await row(done)).goal_stage], ['done', 'ready']);

    // the weekly cycle goes on: done goals leave the wall, their text proof stays
    const cycles = Object.create(BoardCyclesService.prototype);
    const proofs = () => db.query('SELECT task_id, text, proof FROM goal_lines WHERE task_id = $1', [doing]);
    const proof = await proofs();
    await db.transaction((manager) =>
      cycles.closeAndAdvanceInTransaction(
        manager, project,
        manager.getRepository('BoardCycle').create({
          ...{ id: cycle.id, organizationId: org.id, projectId: project.id, startDate: '2026-01-01', endDate: '2026-01-07' },
          createdAt: new Date(), updatedAt: new Date(),
        }),
      ),
    );
    assert.ok((await row(doing)).archived_in_cycle_id);
    assert.equal((await row(doing)).goal_stage, 'done');
    assert.deepEqual(await proofs(), proof);
    const listed = async (query) => (await goals.list(boss.id, query)).items.map((goal) => goal.id);
    assert.ok(!(await listed({})).includes(doing));
    assert.ok((await listed({ archived: 'true' })).includes(archived));
    assert.ok(!(await listed({ archived: 'true' })).includes(late));
    assert.deepEqual(await listed({ q: 'Old pri' }), [archived]);

    // reopening an archived goal puts it back on the wall, so it cannot disappear
    await save([{ id: doing, stage: 'running' }]);
    assert.equal((await row(doing)).archived_in_cycle_id, null);
    assert.ok((await listed({})).includes(doing));

    await new ProjectGoalsSince1790902155000().down(runner);
    console.log('goals switch: ok');
  } finally {
    await runner.release();
    await db.destroy();
  }
}).catch((error) => {
  console.error(error);
  process.exit(1);
});
