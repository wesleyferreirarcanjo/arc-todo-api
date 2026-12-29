import { MigrationInterface, QueryRunner } from 'typeorm';

export class DesignAudit1790902132000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`
      CREATE TABLE design_audit_screens (
        audit_id uuid REFERENCES generation_jobs(id) ON DELETE CASCADE,
        unit_id text, PRIMARY KEY (audit_id,unit_id),
        screen jsonb NOT NULL, findings jsonb NOT NULL, status text NOT NULL,
        fingerprint text NOT NULL, hashes jsonb NOT NULL, expires timestamptz NOT NULL,
        source_id uuid REFERENCES generation_resources(id) ON DELETE CASCADE
      );
      CREATE INDEX design_audit_cache ON design_audit_screens(fingerprint) WHERE status='reviewed';
      CREATE INDEX design_audit_findings ON design_audit_screens USING gin(findings jsonb_path_ops);
    `);
  }
  async down(runner: QueryRunner) {
    await runner.query('DROP TABLE design_audit_screens');
  }
}
