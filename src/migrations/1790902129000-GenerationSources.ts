import { MigrationInterface, QueryRunner } from 'typeorm';

export class GenerationSources1790902129000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`
      CREATE TABLE generation_resources (
        id uuid PRIMARY KEY, job_id uuid NOT NULL, unit_id text NOT NULL,
        FOREIGN KEY (job_id, unit_id) REFERENCES generation_units ON DELETE CASCADE,
        kind text NOT NULL, metadata jsonb NOT NULL, hashes jsonb NOT NULL DEFAULT '{}',
        created_at timestamptz NOT NULL DEFAULT now(), expires timestamptz NOT NULL,
        state text NOT NULL DEFAULT 'ready', lease uuid, bucket text, object_key text, pending bytea,
        size_bytes int, transfer_id uuid UNIQUE, transfer_until timestamptz
      );
      CREATE INDEX generation_resources_job ON generation_resources(job_id, created_at);
      CREATE INDEX generation_resources_expiry ON generation_resources(expires);
      CREATE TABLE generation_captures (
        run_id uuid PRIMARY KEY REFERENCES qa_runs ON DELETE CASCADE,
        job_id uuid NOT NULL, unit_id text NOT NULL, lease uuid NOT NULL, authorization_id uuid UNIQUE,
        FOREIGN KEY (job_id,unit_id) REFERENCES generation_units ON DELETE CASCADE,
        approval jsonb, expires timestamptz NOT NULL
      );
    `);
  }
  async down(runner: QueryRunner) {
    await runner.query('DROP TABLE generation_captures, generation_resources');
  }
}
