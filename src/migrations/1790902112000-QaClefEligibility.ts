import { MigrationInterface, QueryRunner } from 'typeorm';

export class QaClefEligibility1790902112000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`CREATE TABLE qa_clef_eligibility (
      account text PRIMARY KEY, paused_until timestamptz NOT NULL,
      reason text NOT NULL, checked_at timestamptz NOT NULL DEFAULT now()
    )`);
  }
  async down(q: QueryRunner) {
    await q.query('DROP TABLE qa_clef_eligibility');
  }
}
