import { MigrationInterface, QueryRunner } from 'typeorm';

export class DesignFonts1790902125000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query('ALTER TABLE project_design_assets ADD COLUMN IF NOT EXISTS font jsonb');
  }

  async down(q: QueryRunner) {
    await q.query('ALTER TABLE project_design_assets DROP COLUMN IF EXISTS font');
  }
}
