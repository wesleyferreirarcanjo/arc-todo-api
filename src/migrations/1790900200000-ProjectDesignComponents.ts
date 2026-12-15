import { MigrationInterface, QueryRunner } from 'typeorm';

export class ProjectDesignComponents1790900200000 implements MigrationInterface {
  name = 'ProjectDesignComponents1790900200000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "project_design_components" (
        "id" uuid NOT NULL,
        "design_id" uuid NOT NULL,
        "name" text NOT NULL,
        "path" text NOT NULL DEFAULT '',
        "main_page_id" uuid,
        "main_node_id" text,
        "tree" jsonb NOT NULL,
        "deleted_at" TIMESTAMPTZ,
        "updated_at" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_project_design_components" PRIMARY KEY ("id"),
        CONSTRAINT "FK_project_design_components_design" FOREIGN KEY ("design_id")
          REFERENCES "project_designs"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_project_design_components_page" FOREIGN KEY ("main_page_id")
          REFERENCES "project_design_pages"("id") ON DELETE SET NULL
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_project_design_components_design"
      ON "project_design_components" ("design_id")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "project_design_components"`);
  }
}
