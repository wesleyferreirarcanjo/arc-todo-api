import { MigrationInterface, QueryRunner } from 'typeorm';

/** Goals, jobs and systems under today's cards. Additive only. */
export class Goals1790902146000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`CREATE TABLE project_systems (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      parent_id uuid REFERENCES project_systems(id) ON DELETE CASCADE,
      name text NOT NULL,
      about text,
      shared boolean NOT NULL DEFAULT false,
      sort_order int NOT NULL DEFAULT 0,
      map_id text,
      record_id text)`);
    await runner.query(`ALTER TABLE tasks
      ADD goal_stage text NOT NULL DEFAULT 'backlog'
        CHECK (goal_stage IN ('backlog','discuss','ready','running','done')),
      ADD goal_place text CHECK (goal_place IN ('new','next','later','dropped')),
      ADD goal_size text CHECK (goal_size IN ('small','medium','large')),
      ADD goal_position double precision,
      ADD goal_objective text,
      ADD goal_limits jsonb NOT NULL DEFAULT '[]',
      ADD system_id uuid REFERENCES project_systems(id) ON DELETE SET NULL,
      ADD feature_id uuid REFERENCES project_systems(id) ON DELETE SET NULL,
      ADD after_ids uuid[] NOT NULL DEFAULT '{}',
      ADD touches text[] NOT NULL DEFAULT '{}',
      ADD goal_suggestion jsonb,
      ADD added_by text NOT NULL DEFAULT 'person' CHECK (added_by IN ('person','ai')),
      ADD job_steps jsonb NOT NULL DEFAULT '[]',
      ADD job_step_at int,
      ADD held_by_run_id uuid,
      ADD held_until timestamptz,
      ADD stopped boolean NOT NULL DEFAULT false`);
    // Filled once; same mapping as stageAfterStatus('backlog', status).
    await runner.query(`UPDATE tasks SET goal_stage = CASE status::text
      WHEN 'todo' THEN 'backlog' WHEN 'done' THEN 'done' ELSE 'running' END`);
    await runner.query(`CREATE TABLE goal_lines (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      task_id uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      position int NOT NULL,
      text text NOT NULL,
      done boolean NOT NULL DEFAULT false,
      proof jsonb,
      source text NOT NULL DEFAULT 'goal' CHECK (source IN ('goal','import')))`);
    await runner.query(`CREATE TABLE goal_needs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      task_id uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      kind text NOT NULL CHECK (kind IN ('decide','approve')),
      state text NOT NULL DEFAULT 'open' CHECK (state IN ('open','answered','withdrawn')),
      body jsonb NOT NULL,
      answer jsonb,
      asked_by text,
      answered_by_id uuid,
      created_at timestamptz NOT NULL DEFAULT now(),
      answered_at timestamptz)`);
    await runner.query(`CREATE TABLE system_rules (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      system_id uuid,
      text text NOT NULL,
      need_id uuid,
      active boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now())`);
    await runner.query(`CREATE TABLE goal_notes (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      task_id uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      kind text NOT NULL CHECK (kind IN ('handoff','step','reply')),
      agent text,
      body jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now())`);
    await runner.query(`CREATE INDEX tasks_goal_stage ON tasks (project_id, goal_stage)
      WHERE parent_task_id IS NULL AND archived_in_cycle_id IS NULL`);
    await runner.query('CREATE INDEX goal_needs_state ON goal_needs (state, task_id)');
    await runner.query('CREATE INDEX goal_lines_task ON goal_lines (task_id, position)');
    await runner.query('CREATE INDEX project_systems_tree ON project_systems (project_id, parent_id, sort_order)');
  }

  async down(runner: QueryRunner) {
    await runner.query('DROP INDEX tasks_goal_stage');
    await runner.query('DROP TABLE goal_notes, system_rules, goal_needs, goal_lines');
    await runner.query(`ALTER TABLE tasks
      DROP goal_stage, DROP goal_place, DROP goal_size, DROP goal_position, DROP goal_objective,
      DROP goal_limits, DROP system_id, DROP feature_id, DROP after_ids, DROP touches,
      DROP goal_suggestion, DROP added_by, DROP job_steps, DROP job_step_at, DROP held_by_run_id,
      DROP held_until, DROP stopped`);
    await runner.query('DROP TABLE project_systems');
  }
}
