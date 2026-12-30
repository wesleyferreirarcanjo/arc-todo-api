import { MigrationInterface, QueryRunner } from 'typeorm';

export class VerificationPolicy1790902135000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query('ALTER TABLE projects ADD COLUMN verification_policy jsonb');
    await runner.query(`CREATE TABLE verification_policy_audit (
      project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      request_id uuid NOT NULL, actor_id uuid NOT NULL,
      changed_at timestamptz NOT NULL DEFAULT now(), policy jsonb NOT NULL,
      PRIMARY KEY (project_id, request_id))`);
  }
  async down(runner: QueryRunner) {
    await runner.query('DROP TABLE verification_policy_audit');
    await runner.query('ALTER TABLE projects DROP COLUMN verification_policy');
  }
}
