import { MigrationInterface, QueryRunner } from 'typeorm';

/** Discussion pages and their answers. Additive only. */
export class Discussions1790902149000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`CREATE TABLE project_discussions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      system_id uuid REFERENCES project_systems(id) ON DELETE SET NULL,
      task_ids uuid[] NOT NULL DEFAULT '{}',
      title text NOT NULL,
      blocks jsonb NOT NULL,
      revision int NOT NULL DEFAULT 1,
      answers jsonb NOT NULL DEFAULT '{}',
      state text NOT NULL DEFAULT 'open' CHECK (state IN ('open','answered','closed')),
      created_by_id uuid REFERENCES users(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now())`);
    await runner.query(
      'CREATE INDEX project_discussions_project ON project_discussions (project_id, updated_at DESC)',
    );
  }

  async down(runner: QueryRunner) {
    await runner.query('DROP TABLE project_discussions');
  }
}
