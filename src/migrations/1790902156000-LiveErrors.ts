import { MigrationInterface, QueryRunner } from 'typeorm';

/** Errors of a project's live sites, grouped, each with the bug goal made for it. Additive only. */
export class LiveErrors1790902156000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`CREATE TABLE live_error_groups (
      project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      fingerprint text NOT NULL,
      task_id uuid REFERENCES tasks(id) ON DELETE SET NULL,
      count int NOT NULL DEFAULT 0,
      first_line text NOT NULL,
      last_seen_at timestamptz NOT NULL,
      PRIMARY KEY (project_id, fingerprint))`);
    await runner.query('ALTER TABLE project_qa_profiles ADD COLUMN IF NOT EXISTS live_errors boolean NOT NULL DEFAULT false');
    await runner.query('ALTER TABLE project_qa_profiles ADD COLUMN IF NOT EXISTS live_errors_read_to timestamptz');
  }

  async down(runner: QueryRunner) {
    await runner.query('DROP TABLE live_error_groups');
    await runner.query('ALTER TABLE project_qa_profiles DROP COLUMN live_errors, DROP COLUMN live_errors_read_to');
  }
}
