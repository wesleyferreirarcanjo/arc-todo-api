import { MigrationInterface, QueryRunner } from 'typeorm';

export class ProductLook1790902134000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query('ALTER TABLE project_products ADD COLUMN look jsonb');
  }
  async down(runner: QueryRunner) {
    await runner.query('ALTER TABLE project_products DROP COLUMN look');
  }
}
