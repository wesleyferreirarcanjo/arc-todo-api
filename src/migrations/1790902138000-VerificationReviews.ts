import { MigrationInterface, QueryRunner } from 'typeorm';

export class VerificationReviews1790902138000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`CREATE TABLE verification_reviews (
      id uuid PRIMARY KEY,
      project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      actor_id uuid NOT NULL, revision text NOT NULL, selection jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp())`);
  }

  async down(runner: QueryRunner) {
    await runner.query('DROP TABLE verification_reviews');
  }
}
