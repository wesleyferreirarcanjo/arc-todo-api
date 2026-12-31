import { MigrationInterface, QueryRunner } from 'typeorm';

/** Goals picked to start with one pasted text. Additive only. */
export class GoalBatches1790902151000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`CREATE TABLE goal_batches (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      task_ids uuid[] NOT NULL,
      tool text NOT NULL CHECK (tool IN ('claude_code','codex','other')),
      agents int NOT NULL CHECK (agents BETWEEN 1 AND 10),
      created_by_id uuid NOT NULL,
      taken_at timestamptz,
      taken_by text,
      created_at timestamptz NOT NULL DEFAULT now())`);
    await runner.query('CREATE INDEX goal_batches_task_ids ON goal_batches USING gin (task_ids)');
  }

  async down(runner: QueryRunner) {
    await runner.query('DROP TABLE goal_batches');
  }
}
