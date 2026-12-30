import { MigrationInterface, QueryRunner } from 'typeorm';

export class VerificationJournal1790902136000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`CREATE TABLE verification_journal (
      project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      decision_id uuid NOT NULL, action text NOT NULL CHECK (action IN ('complete','reverse')),
      actor_id uuid NOT NULL, task_id uuid NOT NULL, recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      summary jsonb NOT NULL, PRIMARY KEY (project_id, decision_id, action))`);
  }

  async down(runner: QueryRunner) {
    await runner.query('DROP TABLE verification_journal');
  }
}
