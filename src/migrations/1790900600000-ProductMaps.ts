import { MigrationInterface, QueryRunner } from 'typeorm';

/** A project owns many named Product maps; each map has its own revision and records. */
export class ProductMaps1790900600000 implements MigrationInterface {
  name = 'ProductMaps1790900600000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "project_products"
        ADD COLUMN IF NOT EXISTS "map_id" text NOT NULL DEFAULT 'main',
        ADD COLUMN IF NOT EXISTS "name" text NOT NULL DEFAULT ''
    `);
    // An existing single map keeps its records under map "main", named after its project.
    await queryRunner.query(`
      UPDATE "project_products" pp SET "name" = p."name"
      FROM "projects" p WHERE p."id" = pp."project_id" AND pp."name" = ''
    `);
    await queryRunner.query(`ALTER TABLE "project_products" DROP CONSTRAINT "PK_project_products"`);
    await queryRunner.query(`
      ALTER TABLE "project_products"
        ADD CONSTRAINT "PK_project_products" PRIMARY KEY ("project_id", "map_id"),
        ALTER COLUMN "map_id" DROP DEFAULT,
        ALTER COLUMN "name" DROP DEFAULT
    `);

    await queryRunner.query(`
      ALTER TABLE "project_product_records"
        ADD COLUMN IF NOT EXISTS "map_id" text NOT NULL DEFAULT 'main'
    `);
    await queryRunner.query(`
      ALTER TABLE "project_product_records"
        DROP CONSTRAINT "FK_project_product_records_parent",
        DROP CONSTRAINT "PK_project_product_records"
    `);
    await queryRunner.query(`
      ALTER TABLE "project_product_records"
        ADD CONSTRAINT "PK_project_product_records" PRIMARY KEY ("project_id", "map_id", "id"),
        ADD CONSTRAINT "FK_project_product_records_parent" FOREIGN KEY ("project_id", "map_id", "parent_id")
          REFERENCES "project_product_records"("project_id", "map_id", "id") DEFERRABLE INITIALLY DEFERRED,
        ADD CONSTRAINT "FK_project_product_records_map" FOREIGN KEY ("project_id", "map_id")
          REFERENCES "project_products"("project_id", "map_id") ON DELETE CASCADE,
        ALTER COLUMN "map_id" DROP DEFAULT
    `);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_project_product_records_parent"`);
    await queryRunner.query(`
      CREATE INDEX "IDX_project_product_records_parent"
      ON "project_product_records" ("project_id", "map_id", "parent_id")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Down keeps only map "main"; other maps cannot fit the one-map-per-project shape.
    await queryRunner.query(`DELETE FROM "project_products" WHERE "map_id" <> 'main'`);
    await queryRunner.query(`
      ALTER TABLE "project_product_records"
        DROP CONSTRAINT "FK_project_product_records_map",
        DROP CONSTRAINT "FK_project_product_records_parent",
        DROP CONSTRAINT "PK_project_product_records"
    `);
    await queryRunner.query(`
      ALTER TABLE "project_product_records"
        ADD CONSTRAINT "PK_project_product_records" PRIMARY KEY ("project_id", "id"),
        ADD CONSTRAINT "FK_project_product_records_parent" FOREIGN KEY ("project_id", "parent_id")
          REFERENCES "project_product_records"("project_id", "id") DEFERRABLE INITIALLY DEFERRED,
        DROP COLUMN "map_id"
    `);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_project_product_records_parent"`);
    await queryRunner.query(`
      CREATE INDEX "IDX_project_product_records_parent"
      ON "project_product_records" ("project_id", "parent_id")
    `);
    await queryRunner.query(`ALTER TABLE "project_products" DROP CONSTRAINT "PK_project_products"`);
    await queryRunner.query(`
      ALTER TABLE "project_products"
        ADD CONSTRAINT "PK_project_products" PRIMARY KEY ("project_id"),
        DROP COLUMN "map_id",
        DROP COLUMN "name"
    `);
  }
}
