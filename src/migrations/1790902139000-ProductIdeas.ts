import { MigrationInterface, QueryRunner } from 'typeorm';

export class ProductIdeas1790902139000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`CREATE TABLE product_ideas (
      project_id uuid NOT NULL, map_id text NOT NULL,
      owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      id uuid NOT NULL, draft jsonb NOT NULL, links jsonb NOT NULL DEFAULT '{}',
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY(project_id, map_id, owner_id, id),
      FOREIGN KEY(project_id, map_id) REFERENCES project_products(project_id, map_id) ON DELETE CASCADE)`);
  }

  async down(runner: QueryRunner) {
    await runner.query('DROP TABLE product_ideas');
  }
}
