import { MigrationInterface, QueryRunner } from 'typeorm';

export class QaFixtures1790902089100 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`CREATE TABLE qa_fixture_ledger (
    key uuid PRIMARY KEY, run_id uuid NOT NULL REFERENCES qa_runs(id) ON DELETE CASCADE,
    branch_id uuid NOT NULL, position integer NOT NULL, digest varchar NOT NULL,
    handle text, status varchar NOT NULL, UNIQUE(run_id, branch_id, position)
  )`);
  }
  async down(db: QueryRunner) {
    await db.query('DROP TABLE qa_fixture_ledger');
  }
}
