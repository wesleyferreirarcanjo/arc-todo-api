import { MigrationInterface, QueryRunner } from 'typeorm';

export class QaRuns1790902089000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE qa_runs (
      id uuid PRIMARY KEY,
      project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      request_id varchar NOT NULL,
      position integer NOT NULL,
      fingerprint varchar NOT NULL,
      created_at timestamptz NOT NULL,
      active boolean NOT NULL,
      state jsonb NOT NULL,
      UNIQUE(project_id, user_id, request_id, position)
    )`);
    await queryRunner.query('CREATE INDEX qa_runs_ready ON qa_runs (created_at, position) WHERE active');
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE qa_runs');
  }
}
