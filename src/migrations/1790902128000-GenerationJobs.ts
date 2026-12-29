import { MigrationInterface, QueryRunner } from 'typeorm';

export class GenerationJobs1790902128000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`
      CREATE TABLE generation_jobs (
        id uuid PRIMARY KEY, owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        revision int NOT NULL, state text NOT NULL, plan jsonb NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX generation_history ON generation_jobs(project_id, owner_id, (plan->>'product'), created_at DESC);
      CREATE TABLE generation_units (
        job_id uuid REFERENCES generation_jobs(id) ON DELETE CASCADE, unit_id text,
        fingerprint text NOT NULL, state text NOT NULL, revision int NOT NULL, attempts int NOT NULL,
        depends_on jsonb NOT NULL, result_hashes jsonb NOT NULL,
        lease uuid, worker_id text, expires_at timestamptz, usage jsonb, decision text,
        PRIMARY KEY(job_id, unit_id)
      );
      CREATE TABLE generation_requests (
        owner_id uuid REFERENCES users(id) ON DELETE CASCADE,
        project_id uuid REFERENCES projects(id) ON DELETE CASCADE,
        request_id text, operation text NOT NULL, digest text NOT NULL, result jsonb NOT NULL,
        PRIMARY KEY(owner_id, project_id, request_id)
      );
    `);
  }
  async down(runner: QueryRunner) {
    await runner.query('DROP TABLE generation_requests, generation_units, generation_jobs');
  }
}
