import { MigrationInterface, QueryRunner } from 'typeorm';

export class QaFindings1790902111000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`CREATE TABLE qa_findings (
 finding_id uuid PRIMARY KEY, run_id uuid NOT NULL, key text, report_id uuid,
 status text NOT NULL, audit jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now()
 );
 CREATE INDEX qa_findings_run ON qa_findings(run_id);
 CREATE INDEX qa_findings_key ON qa_findings(key);
 CREATE INDEX qa_findings_queue ON qa_findings(updated_at) WHERE status='queued'`);
  }
  async down(q: QueryRunner) {
    await q.query('DROP TABLE qa_findings');
  }
}
