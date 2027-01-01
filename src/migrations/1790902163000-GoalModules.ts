import { MigrationInterface, QueryRunner } from 'typeorm';

/** A goal as a whole module: its planned agents and the model settings. Additive only. */
export class GoalModules1790902163000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query('ALTER TABLE tasks ADD goal_agents smallint');
    await runner.query('ALTER TABLE users ADD agent_models jsonb');
    await runner.query('ALTER TABLE projects ADD agent_models jsonb');
    await this.batchLimit(runner, 1000);
  }

  async down(runner: QueryRunner) {
    await runner.query('UPDATE goal_batches SET agents = 10 WHERE agents > 10');
    await this.batchLimit(runner, 10);
    await runner.query('ALTER TABLE projects DROP agent_models');
    await runner.query('ALTER TABLE users DROP agent_models');
    await runner.query('ALTER TABLE tasks DROP goal_agents');
  }

  private async batchLimit(runner: QueryRunner, most: number) {
    await runner.query(`ALTER TABLE goal_batches DROP CONSTRAINT goal_batches_agents_check,
      ADD CONSTRAINT goal_batches_agents_check CHECK (agents BETWEEN 1 AND ${most})`);
  }
}
