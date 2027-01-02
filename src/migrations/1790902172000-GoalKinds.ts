import { MigrationInterface, QueryRunner } from 'typeorm';

/** The kind of a goal that is not a bug. Null means no kind yet. Additive only. */
export class GoalKinds1790902172000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`ALTER TABLE tasks ADD goal_kind text
      CHECK (goal_kind IN ('module','feature','improvement','design','rewrite','upkeep'))`);
  }

  async down(runner: QueryRunner) {
    await runner.query('ALTER TABLE tasks DROP goal_kind');
  }
}
