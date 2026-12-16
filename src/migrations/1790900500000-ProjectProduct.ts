import { MigrationInterface, QueryRunner } from 'typeorm';

export class ProjectProduct1790900500000 implements MigrationInterface {
  name = 'ProjectProduct1790900500000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "project_products" (
        "project_id" uuid NOT NULL,
        "revision" integer NOT NULL DEFAULT 0,
        "updated_at" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_project_products" PRIMARY KEY ("project_id"),
        CONSTRAINT "FK_project_products_project" FOREIGN KEY ("project_id")
          REFERENCES "projects"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "project_product_records" (
        "project_id" uuid NOT NULL,
        "id" text NOT NULL,
        "kind" text NOT NULL,
        "parent_id" text,
        "title" text NOT NULL,
        "summary" text NOT NULL DEFAULT '',
        "links" jsonb NOT NULL DEFAULT '[]',
        "body" jsonb NOT NULL DEFAULT '{}',
        "hash" text NOT NULL,
        "search_text" text NOT NULL DEFAULT '',
        "updated_by" uuid,
        "updated_at" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_project_product_records" PRIMARY KEY ("project_id", "id"),
        CONSTRAINT "CHK_project_product_records_kind" CHECK ("kind" IN (
          'concept','module','feature','technical_concept','implementation',
          'rule','okf','glossary','image'
        )),
        CONSTRAINT "FK_project_product_records_project" FOREIGN KEY ("project_id")
          REFERENCES "projects"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_project_product_records_parent" FOREIGN KEY ("project_id", "parent_id")
          REFERENCES "project_product_records"("project_id", "id") DEFERRABLE INITIALLY DEFERRED,
        CONSTRAINT "FK_project_product_records_user" FOREIGN KEY ("updated_by")
          REFERENCES "users"("id") ON DELETE SET NULL
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_project_product_records_parent"
      ON "project_product_records" ("project_id", "parent_id")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "project_product_records"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "project_products"`);
  }
}
