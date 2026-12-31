import { MigrationInterface, QueryRunner } from 'typeorm';

export class SkillRefresh1790902145000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`CREATE TABLE skill_refresh_jobs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      owner_id uuid NOT NULL, device_id uuid NOT NULL, source_id text NOT NULL,
      request_id uuid NOT NULL, ticket_hash text NOT NULL UNIQUE, command_id text,
      status text NOT NULL CHECK (status IN ('queued','running','succeeded','partial','failed')),
      expires_at timestamptz NOT NULL, last_successful_at timestamptz,
      unavailable_sources text[] NOT NULL DEFAULT '{}', error_code text,
      UNIQUE(owner_id, request_id)
    )`);
    await runner.query(`CREATE UNIQUE INDEX active_skill_refresh ON skill_refresh_jobs
      (owner_id, device_id) WHERE status IN ('queued','running')`);
  }
  async down(runner: QueryRunner) {
    await runner.query('DROP TABLE skill_refresh_jobs');
  }
}
