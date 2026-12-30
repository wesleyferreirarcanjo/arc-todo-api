import { MigrationInterface, QueryRunner } from 'typeorm';

export class ManualReview1790902143000 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`CREATE TABLE manual_review_launches (
      task_id uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      version text NOT NULL, revision text NOT NULL, launch_id uuid UNIQUE NOT NULL,
      launched_at timestamptz NOT NULL DEFAULT now(),
      receipt_id uuid UNIQUE, answer jsonb, answered_at timestamptz,
      PRIMARY KEY (task_id, project_id, user_id, version))`);
  }

  async down(db: QueryRunner) {
    await db.query('DROP TABLE manual_review_launches');
  }
}
