import { MigrationInterface, QueryRunner } from 'typeorm';

/** The AI may also suggest to group cards into one module. Additive only. */
export class GoalGroups1790902164000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await kinds(runner, `'same','done','split','drop','first','group'`);
  }

  async down(runner: QueryRunner) {
    await runner.query(`DELETE FROM goal_tips WHERE kind = 'group'`);
    await kinds(runner, `'same','done','split','drop','first'`);
  }
}

async function kinds(runner: QueryRunner, list: string) {
  await runner.query('ALTER TABLE goal_tips DROP CONSTRAINT goal_tips_kind_check');
  await runner.query(`ALTER TABLE goal_tips ADD CONSTRAINT goal_tips_kind_check CHECK (kind IN (${list}))`);
}
