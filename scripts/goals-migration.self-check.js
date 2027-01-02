const assert = require('node:assert/strict');
const { randomUUID: uuid } = require('node:crypto');
const { DataSource } = require('typeorm');
const { withCluster } = require('./pg-cluster');
const { entities } = require('../dist/database/database.config');
const { stageAfterStatus } = require('../dist/goals/goal-stage.util');
const { Goals1790902146000 } = require('../dist/migrations/1790902146000-Goals');
const { GoalBatches1790902151000 } = require('../dist/migrations/1790902151000-GoalBatches');
const { GoalModules1790902163000 } = require('../dist/migrations/1790902163000-GoalModules');
const { GoalKinds1790902172000 } = require('../dist/migrations/1790902172000-GoalKinds');
const { GoalAgreement1790902173000 } = require('../dist/migrations/1790902173000-GoalAgreement');
const { Task } = require('../dist/tasks/task.entity');
const { ProjectSystem } = require('../dist/goals/project-system.entity');
const { GoalLine } = require('../dist/goals/goal-line.entity');
const { GoalNeed } = require('../dist/goals/goal-need.entity');
const { SystemRule } = require('../dist/goals/system-rule.entity');
const { GoalNote } = require('../dist/goals/goal-note.entity');

// The tables as they are before the migration.
const BEFORE = [
  'CREATE TABLE projects (id uuid PRIMARY KEY)',
  'CREATE TABLE users (id uuid PRIMARY KEY)',
  `CREATE TYPE task_status_enum AS ENUM ('todo','in_progress','dev_test','qa_test','done')`,
  `CREATE TYPE task_criticity AS ENUM ('low','medium','high','critical')`,
  `CREATE TABLE tasks (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), title varchar NOT NULL, description text,
    business_description text, plan_code_description text, test_description text,
    status task_status_enum NOT NULL DEFAULT 'todo', criticity task_criticity NOT NULL DEFAULT 'medium',
    due_date timestamptz, project_id uuid NOT NULL REFERENCES projects(id), created_by_id uuid,
    assignee_id uuid, parent_task_id uuid REFERENCES tasks(id) ON DELETE CASCADE,
    task_number int NOT NULL, archived_in_cycle_id uuid, category varchar(32) NOT NULL DEFAULT 'other',
    metadata jsonb NOT NULL DEFAULT '{}', is_bug boolean NOT NULL DEFAULT false, bug_reason text,
    bugged_at timestamptz, bugged_by_id uuid, qa_checklist_state jsonb NOT NULL DEFAULT '{}',
    created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now())`,
];

withCluster(async (options) => {
  const db = await new DataSource({ ...options, entities }).initialize();
  const runner = db.createQueryRunner();
  try {
    for (const sql of BEFORE) await db.query(sql);
    const projectId = uuid();
    await db.query('INSERT INTO projects VALUES ($1)', [projectId]);

    const statuses = ['todo', 'in_progress', 'dev_test', 'qa_test', 'done'];
    const add = async (number, status, parent = null, archived = null) =>
      (await db.query(
        `INSERT INTO tasks (title, project_id, task_number, status, parent_task_id, archived_in_cycle_id)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [`card ${number}`, projectId, number, status, parent, archived],
      ))[0].id;
    const ids = [];
    for (const [i, status] of statuses.entries()) ids.push(await add(i + 1, status));
    await add(6, 'done', null, uuid()); // archived
    await add(7, 'in_progress', ids[0]); // child

    const shape = async () => ({
      rows: await db.query('SELECT to_jsonb(t) AS row FROM tasks t ORDER BY task_number'),
      columns: await db.query(
        `SELECT table_name, column_name FROM information_schema.columns
         WHERE table_schema = 'public' ORDER BY 1, 2`,
      ),
      indexes: await db.query(`SELECT indexname FROM pg_indexes WHERE schemaname = 'public' ORDER BY 1`),
    });
    const before = await shape();

    const migration = new Goals1790902146000();
    await migration.up(runner);

    const after = await db.query('SELECT * FROM tasks ORDER BY task_number');
    assert.equal(after.length, before.rows.length);
    for (const [i, row] of after.entries()) {
      const old = before.rows[i].row;
      assert.equal(row.id, old.id);
      assert.equal(row.task_number, old.task_number);
      assert.equal(row.status, old.status);
      assert.equal(row.goal_stage, stageAfterStatus('backlog', old.status), `card ${old.task_number}`);
    }

    const later = [new GoalBatches1790902151000(), new GoalModules1790902163000(), new GoalKinds1790902172000(), new GoalAgreement1790902173000()];
    for (const step of later) await step.up(runner);

    // Every new entity reads and writes what the migration made.
    const task = await db.getRepository(Task).findOneByOrFail({ id: ids[0] });
    assert.deepEqual(
      [task.goalLimits, task.afterIds, task.touches, task.jobSteps, task.addedBy, task.stopped],
      [[], [], [], [], 'person', false],
    );
    const system = await db.getRepository(ProjectSystem).save({ projectId, name: 'Board' });
    const feature = await db.getRepository(ProjectSystem).save({ projectId, parentId: system.id, name: 'Cards' });
    await db.getRepository(GoalLine).save({ taskId: task.id, position: 0, text: 'It works' });
    await db.getRepository(GoalNeed).save({ taskId: task.id, kind: 'decide', body: { question: 'Which?' } });
    await db.getRepository(SystemRule).save({ projectId, systemId: system.id, text: 'No dates' });
    await db.getRepository(GoalNote).save({ taskId: task.id, kind: 'handoff', body: {} });
    for (const entity of [GoalLine, GoalNeed, SystemRule, GoalNote]) {
      assert.equal((await db.getRepository(entity).find()).length, 1, entity.name);
    }
    await db.query('UPDATE tasks SET system_id = $1, feature_id = $2 WHERE id = $3', [system.id, feature.id, task.id]);
    await db.query('DELETE FROM project_systems WHERE id = $1', [system.id]);
    const [freed] = await db.query('SELECT system_id, feature_id FROM tasks WHERE id = $1', [task.id]);
    assert.deepEqual(freed, { system_id: null, feature_id: null });
    await assert.rejects(db.query(`UPDATE tasks SET goal_stage = 'blocked'`), /check constraint/);
    assert.equal(task.goalKind, null); // No backfill.
    await db.query(`UPDATE tasks SET goal_kind = 'rewrite' WHERE id = $1`, [task.id]);
    for (const kind of ['bug', 'goal']) {
      await assert.rejects(db.query('UPDATE tasks SET goal_kind = $1', [kind]), /check constraint/);
    }

    for (const step of [...later].reverse()) await step.down(runner);
    await migration.down(runner);
    assert.deepEqual(await shape(), before);
    console.log('goals migration: ok');
  } finally {
    await runner.release();
    await db.destroy();
  }
}).catch((error) => {
  console.error(error);
  process.exit(1);
});
