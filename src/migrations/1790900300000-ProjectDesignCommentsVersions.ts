import { MigrationInterface, QueryRunner } from 'typeorm';

export class ProjectDesignCommentsVersions1790900300000
  implements MigrationInterface
{
  name = 'ProjectDesignCommentsVersions1790900300000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "project_design_page_comments" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "page_id" uuid NOT NULL,
        "board_id" text,
        "x" numeric NOT NULL,
        "y" numeric NOT NULL,
        "parent_id" uuid,
        "body" text NOT NULL,
        "author_id" uuid,
        "status" text NOT NULL DEFAULT 'open',
        "resolved_by" uuid,
        "resolved_at" TIMESTAMPTZ,
        "created_at" TIMESTAMP NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_project_design_page_comments" PRIMARY KEY ("id"),
        CONSTRAINT "CHK_project_design_page_comments_status" CHECK ("status" IN ('open','resolved')),
        CONSTRAINT "FK_project_design_page_comments_page" FOREIGN KEY ("page_id")
          REFERENCES "project_design_pages"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_project_design_page_comments_parent" FOREIGN KEY ("parent_id")
          REFERENCES "project_design_page_comments"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_project_design_page_comments_author" FOREIGN KEY ("author_id")
          REFERENCES "users"("id") ON DELETE SET NULL
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_project_design_page_comments_page"
      ON "project_design_page_comments" ("page_id", "created_at")
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "project_design_versions" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "page_id" uuid NOT NULL,
        "name" text,
        "auto" boolean NOT NULL,
        "doc" jsonb NOT NULL,
        "page_version" integer NOT NULL,
        "author_id" uuid,
        "created_at" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_project_design_versions" PRIMARY KEY ("id"),
        CONSTRAINT "FK_project_design_versions_page" FOREIGN KEY ("page_id")
          REFERENCES "project_design_pages"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_project_design_versions_author" FOREIGN KEY ("author_id")
          REFERENCES "users"("id") ON DELETE SET NULL
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_project_design_versions_page"
      ON "project_design_versions" ("page_id", "created_at")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "project_design_versions"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "project_design_page_comments"`);
  }
}
