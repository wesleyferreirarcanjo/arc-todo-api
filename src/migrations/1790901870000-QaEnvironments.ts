import { MigrationInterface, QueryRunner } from 'typeorm';

export class QaEnvironments1790901870000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`
    CREATE TABLE qa_environments (
      id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
      project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      kind text NOT NULL DEFAULT 'production',
      origins text[] NOT NULL,
      deployed_build text NOT NULL,
      credential_refs jsonb NOT NULL DEFAULT '{}',
      grants jsonb NOT NULL DEFAULT '[]'
    );
    CREATE INDEX ON qa_environments(project_id);
  `);
  }
  async down(runner: QueryRunner) {
    await runner.query('DROP TABLE qa_environments');
  }
}
