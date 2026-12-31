import { MigrationInterface, QueryRunner } from 'typeorm';

export class TestLogins1790902147000 implements MigrationInterface {
  name = 'TestLogins1790902147000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "project_qa_profiles"
      ADD COLUMN IF NOT EXISTS "fakes" jsonb NOT NULL DEFAULT '[]'
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "project_test_logins" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "project_id" uuid NOT NULL,
        "environment" text NOT NULL,
        "label" text NOT NULL,
        "username" text NOT NULL,
        "cipher" bytea NOT NULL,
        "iv" bytea NOT NULL,
        "tag" bytea NOT NULL,
        "updated_by_id" uuid,
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_project_test_logins" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_project_test_logins_name" UNIQUE ("project_id", "environment", "label"),
        CONSTRAINT "FK_project_test_logins_project" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_project_test_logins_user" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE SET NULL
      )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "project_test_logins"`);
    await queryRunner.query(
      `ALTER TABLE "project_qa_profiles" DROP COLUMN IF EXISTS "fakes"`,
    );
  }
}
