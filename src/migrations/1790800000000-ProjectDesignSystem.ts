import { MigrationInterface, QueryRunner } from 'typeorm';

export class ProjectDesignSystem1790800000000 implements MigrationInterface {
  name = 'ProjectDesignSystem1790800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "project_design_systems" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "project_id" uuid NOT NULL,
        "title" text NOT NULL,
        "breakpoints" integer[] NOT NULL DEFAULT '{375,768,1280,1440}',
        "tokens_css" text NOT NULL DEFAULT '',
        "base_css" text NOT NULL DEFAULT '',
        "created_at" TIMESTAMP NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_project_design_systems" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_project_design_systems_project" UNIQUE ("project_id"),
        CONSTRAINT "FK_project_design_systems_project" FOREIGN KEY ("project_id")
          REFERENCES "projects"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "project_design_boards" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "design_system_id" uuid NOT NULL,
        "kind" text NOT NULL,
        "name" text NOT NULL,
        "slug" text NOT NULL,
        "html" text NOT NULL DEFAULT '',
        "sort_order" integer NOT NULL DEFAULT 0,
        "status" text,
        "task_id" uuid,
        "created_at" TIMESTAMP NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_project_design_boards" PRIMARY KEY ("id"),
        CONSTRAINT "CHK_project_design_boards_kind" CHECK ("kind" IN ('component','page')),
        CONSTRAINT "CHK_project_design_boards_status" CHECK ("status" IS NULL OR "status" IN ('live','planned')),
        CONSTRAINT "UQ_project_design_boards_slug" UNIQUE ("design_system_id", "slug"),
        CONSTRAINT "FK_project_design_boards_design" FOREIGN KEY ("design_system_id")
          REFERENCES "project_design_systems"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_project_design_boards_task" FOREIGN KEY ("task_id")
          REFERENCES "tasks"("id") ON DELETE SET NULL
      )
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "project_design_board_revisions" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "board_id" uuid NOT NULL,
        "html" text NOT NULL,
        "author_id" uuid,
        "created_at" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_project_design_board_revisions" PRIMARY KEY ("id"),
        CONSTRAINT "FK_project_design_revisions_board" FOREIGN KEY ("board_id")
          REFERENCES "project_design_boards"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_project_design_revisions_author" FOREIGN KEY ("author_id")
          REFERENCES "users"("id") ON DELETE SET NULL
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_project_design_revisions_board"
      ON "project_design_board_revisions" ("board_id", "created_at")
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "project_design_comments" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "board_id" uuid NOT NULL,
        "breakpoint" integer NOT NULL,
        "x_pct" numeric(5,2) NOT NULL,
        "y_pct" numeric(5,2) NOT NULL,
        "body" text NOT NULL,
        "author_id" uuid,
        "status" text NOT NULL DEFAULT 'open',
        "resolution_note" text,
        "resolved_by" uuid,
        "resolved_at" TIMESTAMPTZ,
        "created_at" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_project_design_comments" PRIMARY KEY ("id"),
        CONSTRAINT "CHK_project_design_comments_status" CHECK ("status" IN ('open','resolved')),
        CONSTRAINT "FK_project_design_comments_board" FOREIGN KEY ("board_id")
          REFERENCES "project_design_boards"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_project_design_comments_author" FOREIGN KEY ("author_id")
          REFERENCES "users"("id") ON DELETE SET NULL
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_project_design_comments_board"
      ON "project_design_comments" ("board_id", "status")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "project_design_comments"`);
    await queryRunner.query(
      `DROP TABLE IF EXISTS "project_design_board_revisions"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "project_design_boards"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "project_design_systems"`);
  }
}
