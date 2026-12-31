import { MigrationInterface, QueryRunner } from 'typeorm';

/** What one project import wrote, so it can be put back. Additive only. */
export class GoalImports1790902154000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`CREATE TABLE goal_imports (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      created_by_id uuid,
      report jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      undone_at timestamptz)`);
    await runner.query(`CREATE TABLE goal_import_items (
      import_id uuid NOT NULL REFERENCES goal_imports(id) ON DELETE CASCADE,
      task_id uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      before jsonb NOT NULL,
      after jsonb NOT NULL,
      PRIMARY KEY (import_id, task_id))`);
    await runner.query('CREATE INDEX goal_import_items_task ON goal_import_items (task_id)');
  }

  async down(runner: QueryRunner) {
    await runner.query('DROP TABLE goal_import_items, goal_imports');
  }
}
