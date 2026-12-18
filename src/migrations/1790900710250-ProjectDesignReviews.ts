import { MigrationInterface, QueryRunner } from 'typeorm';

export class ProjectDesignReviews1790900710250 implements MigrationInterface {
  name = 'ProjectDesignReviews1790900710250';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "project_design_reviews" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "page_id" uuid NOT NULL,
        "user_id" uuid NOT NULL,
        "state" jsonb NOT NULL DEFAULT '{}',
        "revision" integer NOT NULL DEFAULT 1,
        "pair_code_hash" text,
        "pair_expires_at" TIMESTAMPTZ,
        "session_id" uuid,
        "agent_name" text,
        "paired_at" TIMESTAMPTZ,
        "seq" integer NOT NULL DEFAULT 0,
        "agent_cursor" integer NOT NULL DEFAULT 0,
        "requests" jsonb NOT NULL DEFAULT '[]',
        "proposals" jsonb NOT NULL DEFAULT '[]',
        "created_at" TIMESTAMP NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_project_design_reviews" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_project_design_reviews_page_user" UNIQUE ("page_id", "user_id"),
        CONSTRAINT "FK_project_design_reviews_page" FOREIGN KEY ("page_id")
          REFERENCES "project_design_pages"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_project_design_reviews_user" FOREIGN KEY ("user_id")
          REFERENCES "users"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "IDX_project_design_reviews_session"
      ON "project_design_reviews" ("session_id") WHERE "session_id" IS NOT NULL
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_project_design_reviews_pair_code"
      ON "project_design_reviews" ("pair_code_hash") WHERE "pair_code_hash" IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "project_design_reviews"`);
  }
}
