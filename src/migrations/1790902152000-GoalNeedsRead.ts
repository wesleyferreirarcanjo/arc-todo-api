import { MigrationInterface, QueryRunner } from 'typeorm';

/** When an agent first read an answer, and the push switch for "needs you". */
export class GoalNeedsRead1790902152000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query('ALTER TABLE goal_needs ADD read_at timestamptz');
    await runner.query('ALTER TABLE push_preferences ADD notify_needs_you boolean NOT NULL DEFAULT true');
  }

  async down(runner: QueryRunner) {
    await runner.query('ALTER TABLE push_preferences DROP notify_needs_you');
    await runner.query('ALTER TABLE goal_needs DROP read_at');
  }
}
