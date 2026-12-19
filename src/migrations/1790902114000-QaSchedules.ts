import { MigrationInterface, QueryRunner } from 'typeorm';

export class QaSchedules1790902114000 implements MigrationInterface {
  async up(tx: QueryRunner) {
    await tx.query(`CREATE TABLE qa_schedules (
      id uuid PRIMARY KEY,
      project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      selection jsonb NOT NULL,
      anchor timestamptz NOT NULL,
      next_due_at timestamptz,
      enabled boolean NOT NULL DEFAULT false
    )`);
    await tx.query('CREATE INDEX qa_schedule_due ON qa_schedules(next_due_at) WHERE enabled');
    await tx.query(`CREATE TABLE qa_schedule_occurrences (
      schedule_id uuid REFERENCES qa_schedules(id) ON DELETE CASCADE,
      due_at timestamptz,
      run_ids uuid[] NOT NULL,
      reason text,
      PRIMARY KEY(schedule_id, due_at)
    )`);
  }

  async down(tx: QueryRunner) {
    await tx.query('DROP TABLE qa_schedule_occurrences, qa_schedules');
  }
}
