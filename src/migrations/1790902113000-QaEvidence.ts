import { MigrationInterface, QueryRunner } from 'typeorm';

export class QaEvidence1790902113000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`CREATE TABLE IF NOT EXISTS qa_evidence_policy (
      project_id uuid PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
      mode text NOT NULL CHECK (mode IN ('all','failures','off')),
      retention_days integer NOT NULL CHECK (retention_days BETWEEN 1 AND 3650000),
      max_bytes bigint CHECK (max_bytes BETWEEN 1 AND 9007199254740991),
      CHECK (mode='off' OR max_bytes IS NOT NULL))`);
    await q.query(`CREATE TABLE IF NOT EXISTS qa_evidence_blobs (
      id uuid PRIMARY KEY, project_id uuid NOT NULL, digest text NOT NULL,
      size integer NOT NULL CHECK (size > 0), pending bytea, UNIQUE(project_id,digest))`);
    await q.query('ALTER TABLE qa_run_artifacts ADD COLUMN blob_id uuid REFERENCES qa_evidence_blobs(id)');
    await q.query('CREATE INDEX qa_artifacts_blob ON qa_run_artifacts(blob_id)');
    await q.query(`CREATE TABLE IF NOT EXISTS qa_evidence_retained (ref uuid PRIMARY KEY, blob_id uuid NOT NULL)`);
    await q.query(`UPDATE qa_run_artifacts a SET blob_id=r.blob_id FROM qa_evidence_retained r WHERE r.ref=a.ref`);
    await q.query('DROP TABLE qa_evidence_retained');
  }

  async down(q: QueryRunner) {
    // Older servers only understand per-ref keys. Preserve shared bytes and mappings for re-upgrade.
    await q.query('CREATE TABLE qa_evidence_retained AS SELECT ref,blob_id FROM qa_run_artifacts WHERE blob_id IS NOT NULL');
    await q.query('ALTER TABLE qa_run_artifacts DROP COLUMN blob_id');
  }
}
