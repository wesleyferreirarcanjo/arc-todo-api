import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * #arc-1061: the agent connection moves from one row per page to one row per design and person.
 * Pairings are short-lived, so nothing is migrated; connected agents reconnect.
 */
export class DesignReviewSessions1790901010000 implements MigrationInterface {
  name = 'DesignReviewSessions1790901010000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "project_design_review_sessions" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "design_id" uuid NOT NULL,
        "user_id" uuid NOT NULL,
        "pair_code_hash" text,
        "pair_expires_at" TIMESTAMPTZ,
        "session_id" uuid,
        "agent_name" text,
        "paired_at" TIMESTAMPTZ,
        "seq" integer NOT NULL DEFAULT 0,
        "agent_cursor" integer NOT NULL DEFAULT 0,
        "requests" jsonb NOT NULL DEFAULT '[]',
        "events" jsonb NOT NULL DEFAULT '[]',
        "agent_state" text,
        "agent_message" text,
        "agent_message_at" TIMESTAMPTZ,
        "created_at" TIMESTAMP NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_project_design_review_sessions" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_project_design_review_sessions_design_user" UNIQUE ("design_id", "user_id"),
        CONSTRAINT "FK_project_design_review_sessions_design" FOREIGN KEY ("design_id")
          REFERENCES "project_designs"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_project_design_review_sessions_user" FOREIGN KEY ("user_id")
          REFERENCES "users"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "IDX_project_design_review_sessions_session"
      ON "project_design_review_sessions" ("session_id") WHERE "session_id" IS NOT NULL
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_project_design_review_sessions_pair_code"
      ON "project_design_review_sessions" ("pair_code_hash") WHERE "pair_code_hash" IS NOT NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "project_design_reviews"
        DROP COLUMN IF EXISTS "pair_code_hash",
        DROP COLUMN IF EXISTS "pair_expires_at",
        DROP COLUMN IF EXISTS "session_id",
        DROP COLUMN IF EXISTS "agent_name",
        DROP COLUMN IF EXISTS "paired_at",
        DROP COLUMN IF EXISTS "agent_cursor",
        DROP COLUMN IF EXISTS "requests"
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "project_design_reviews"
        ADD COLUMN IF NOT EXISTS "pair_code_hash" text,
        ADD COLUMN IF NOT EXISTS "pair_expires_at" TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS "session_id" uuid,
        ADD COLUMN IF NOT EXISTS "agent_name" text,
        ADD COLUMN IF NOT EXISTS "paired_at" TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS "agent_cursor" integer NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS "requests" jsonb NOT NULL DEFAULT '[]'
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "IDX_project_design_reviews_session"
      ON "project_design_reviews" ("session_id") WHERE "session_id" IS NOT NULL
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_project_design_reviews_pair_code"
      ON "project_design_reviews" ("pair_code_hash") WHERE "pair_code_hash" IS NOT NULL
    `);
    await queryRunner.query(
      `DROP TABLE IF EXISTS "project_design_review_sessions"`,
    );
  }
}
