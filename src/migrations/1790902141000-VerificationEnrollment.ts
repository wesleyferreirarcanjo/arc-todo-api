import { MigrationInterface, QueryRunner } from 'typeorm';

export class VerificationEnrollment1790902141000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`ALTER TABLE verification_journal DROP CONSTRAINT verification_journal_action_check,
      ADD CONSTRAINT verification_journal_action_check CHECK (action IN ('complete','reverse','review','finding','enroll','detach'))`);
  }

  async down(runner: QueryRunner) {
    await runner.query(`ALTER TABLE verification_journal DROP CONSTRAINT verification_journal_action_check,
      ADD CONSTRAINT verification_journal_action_check CHECK (action IN ('complete','reverse','review','finding'))`);
  }
}
