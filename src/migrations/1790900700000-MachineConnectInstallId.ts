import { MigrationInterface, QueryRunner } from 'typeorm';

/** Stable per-PC install id so reconnecting re-links one machine row. */
export class MachineConnectInstallId1790900700000 implements MigrationInterface {
  name = 'MachineConnectInstallId1790900700000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "machine_connect_sessions"
        ADD COLUMN IF NOT EXISTS "install_id" character varying
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "machine_connect_sessions"
        DROP COLUMN IF EXISTS "install_id"
    `);
  }
}
