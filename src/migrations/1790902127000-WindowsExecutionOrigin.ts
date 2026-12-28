import { MigrationInterface, QueryRunner } from 'typeorm';

export class WindowsExecutionOrigin1790902127000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      ALTER TABLE token_usage
        ADD COLUMN execution_origin varchar CHECK (execution_origin IN ('acp', 'terminal')),
        ADD COLUMN counter_basis varchar CHECK (counter_basis IN ('turn', 'cumulative', 'mixed'))
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query('ALTER TABLE token_usage DROP COLUMN counter_basis, DROP COLUMN execution_origin');
  }
}
