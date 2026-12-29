import { MigrationInterface, QueryRunner } from 'typeorm';

export class Documentation1790902130000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`
      CREATE TABLE documentation_editions (
        owner_id uuid REFERENCES users(id) ON DELETE CASCADE,
        project_id uuid REFERENCES projects(id) ON DELETE CASCADE,
        product text NOT NULL, revision int NOT NULL, chapters jsonb NOT NULL,
        originals jsonb NOT NULL, operation text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (owner_id, project_id, product, revision)
      )`);
  }
  async down(runner: QueryRunner) {
    await runner.query('DROP TABLE documentation_editions');
  }
}
