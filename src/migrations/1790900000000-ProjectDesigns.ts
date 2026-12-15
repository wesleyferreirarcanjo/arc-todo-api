import { MigrationInterface, QueryRunner } from 'typeorm';

export class ProjectDesigns1790900000000 implements MigrationInterface {
  name = 'ProjectDesigns1790900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "project_designs" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "project_id" uuid NOT NULL,
        "title" text NOT NULL,
        "created_at" TIMESTAMP NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_project_designs" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_project_designs_project" UNIQUE ("project_id"),
        CONSTRAINT "FK_project_designs_project" FOREIGN KEY ("project_id")
          REFERENCES "projects"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "project_design_pages" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "design_id" uuid NOT NULL,
        "name" text NOT NULL,
        "kind" text NOT NULL,
        "sort_order" integer NOT NULL DEFAULT 0,
        "doc" jsonb NOT NULL DEFAULT '{"schema":1,"nodes":[]}',
        "version" integer NOT NULL DEFAULT 1,
        "updated_by" uuid,
        "created_at" TIMESTAMP NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_project_design_pages" PRIMARY KEY ("id"),
        CONSTRAINT "CHK_project_design_pages_kind" CHECK ("kind" IN ('components','screen')),
        CONSTRAINT "FK_project_design_pages_design" FOREIGN KEY ("design_id")
          REFERENCES "project_designs"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_project_design_pages_user" FOREIGN KEY ("updated_by")
          REFERENCES "users"("id") ON DELETE SET NULL
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_project_design_pages_design"
      ON "project_design_pages" ("design_id", "sort_order")
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "project_design_assets" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "design_id" uuid NOT NULL,
        "object_key" text NOT NULL,
        "mime" text NOT NULL,
        "size_bytes" integer NOT NULL,
        "width" integer,
        "height" integer,
        "created_by" uuid,
        "created_at" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_project_design_assets" PRIMARY KEY ("id"),
        CONSTRAINT "FK_project_design_assets_design" FOREIGN KEY ("design_id")
          REFERENCES "project_designs"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_project_design_assets_user" FOREIGN KEY ("created_by")
          REFERENCES "users"("id") ON DELETE SET NULL
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_project_design_assets_design"
      ON "project_design_assets" ("design_id")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "project_design_assets"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "project_design_pages"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "project_designs"`);
  }
}
