import { MigrationInterface, QueryRunner } from 'typeorm';

/** When a project moved from the old board to goals; null while it is on the old board. */
export class ProjectGoalsSince1790902155000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query('ALTER TABLE projects ADD goals_since timestamptz NULL');
  }

  async down(runner: QueryRunner) {
    await runner.query('ALTER TABLE projects DROP goals_since');
  }
}
