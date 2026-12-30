import { MigrationInterface, QueryRunner } from 'typeorm';

export class VerificationPlans1790902137000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`CREATE TABLE verification_plans (
      seq bigserial PRIMARY KEY,
      project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      task_id uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      revision uuid NOT NULL, actor_id uuid NOT NULL,
      authored jsonb NOT NULL, snapshot jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp())`);
    await runner.query('CREATE INDEX verification_plans_latest ON verification_plans(task_id, project_id, seq DESC)');
  }

  async down(runner: QueryRunner) {
    await runner.query('DROP TABLE verification_plans');
  }
}
