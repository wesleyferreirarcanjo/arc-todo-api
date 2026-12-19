import { MigrationInterface, QueryRunner } from 'typeorm';

export class QaEvents1790902098000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`CREATE TABLE qa_run_events (
 run_id uuid NOT NULL REFERENCES qa_runs(id) ON DELETE CASCADE,
 seq integer NOT NULL, attempt_id uuid NOT NULL UNIQUE, data jsonb NOT NULL,
 PRIMARY KEY(run_id,seq))`);
    await q.query(`CREATE TABLE qa_run_artifacts (
 ref uuid PRIMARY KEY, run_id uuid NOT NULL, pending bytea,
 expires timestamptz NOT NULL DEFAULT now()+interval '30 days')`);
    await q.query('CREATE INDEX qa_artifacts_expiry ON qa_run_artifacts(expires)');
  }
  async down(q: QueryRunner) {
    await q.query('DROP TABLE qa_run_artifacts, qa_run_events');
  }
}
