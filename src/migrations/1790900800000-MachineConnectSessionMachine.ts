import { MigrationInterface, QueryRunner } from 'typeorm';

/** Links a connect session to the machine created or re-linked on code exchange. */
export class MachineConnectSessionMachine1790900800000
  implements MigrationInterface
{
  name = 'MachineConnectSessionMachine1790900800000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "machine_connect_sessions"
        ADD COLUMN IF NOT EXISTS "machine_id" uuid
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "machine_connect_sessions"
        DROP COLUMN IF EXISTS "machine_id"
    `);
  }
}
