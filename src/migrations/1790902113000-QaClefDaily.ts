import { MigrationInterface, QueryRunner } from 'typeorm';

export class QaClefDaily1790902113000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`CREATE TABLE qa_clef_daily (
      day date PRIMARY KEY, neurons integer NOT NULL CHECK (neurons BETWEEN 0 AND 10000),
      busy boolean NOT NULL
    )`);
    // Leave headroom for pre-ledger checks on rollout day only.
    await q.query(`INSERT INTO qa_clef_daily
      SELECT (now() AT TIME ZONE 'UTC')::date, 1000, false
      WHERE EXISTS (SELECT 1 FROM qa_clef_eligibility
        WHERE (checked_at AT TIME ZONE 'UTC')::date = (now() AT TIME ZONE 'UTC')::date)`);
  }

  async down(q: QueryRunner) {
    await q.query('DROP TABLE qa_clef_daily');
  }
}
