import { MigrationInterface, QueryRunner } from 'typeorm';

/** What was made for each goal. Additive only. */
export class GoalLinks1790902153000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`CREATE TABLE goal_links (
      task_id uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      kind text NOT NULL CHECK (kind IN ('workflow','wireframe','diagram','video','document','discussion')),
      ref_id text NOT NULL,
      label text NOT NULL DEFAULT '',
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (task_id, kind, ref_id))`);
    await runner.query('CREATE INDEX goal_links_target ON goal_links (kind, ref_id)');
  }

  async down(runner: QueryRunner) {
    await runner.query('DROP TABLE goal_links');
  }
}
