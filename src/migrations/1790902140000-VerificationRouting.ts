import { MigrationInterface, QueryRunner } from 'typeorm';

export class VerificationRouting1790902140000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`ALTER TABLE verification_journal DROP CONSTRAINT verification_journal_action_check,
      ADD CONSTRAINT verification_journal_action_check CHECK (action IN ('complete','reverse','review','finding'))`);
  }

  async down(runner: QueryRunner) {
    // Refuse a destructive downgrade if a routing decision has already been recorded.
    await runner.query(`ALTER TABLE verification_journal DROP CONSTRAINT verification_journal_action_check,
      ADD CONSTRAINT verification_journal_action_check CHECK (action IN ('complete','reverse'))`);
  }
}
