import { MigrationInterface, QueryRunner } from 'typeorm';

export class QaLayoutBaselines1790902115000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`CREATE TABLE qa_layout_baselines (
      project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      key text NOT NULL, revision integer NOT NULL CHECK (revision > 0),
      run_id uuid NOT NULL, ref uuid NOT NULL, digest text NOT NULL,
      approved_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY(project_id, key, revision))`);
  }
  async down(q: QueryRunner) {
    await q.query('DROP TABLE qa_layout_baselines');
  }
}
