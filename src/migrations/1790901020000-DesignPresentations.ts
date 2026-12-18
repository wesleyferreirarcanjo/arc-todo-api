import { MigrationInterface, QueryRunner } from 'typeorm';

export class DesignPresentations1790901020000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`
      CREATE TABLE project_design_presentations (
        id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        design_id uuid NOT NULL REFERENCES project_designs ON DELETE CASCADE,
        title varchar(120) NOT NULL,
        slides jsonb NOT NULL DEFAULT '[]',
        built_at timestamptz,
        built_slides jsonb,
        created_by uuid REFERENCES users ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX ON project_design_presentations(design_id);
    `);
  }

  async down(runner: QueryRunner) {
    await runner.query(`DROP TABLE project_design_presentations;`);
  }
}
