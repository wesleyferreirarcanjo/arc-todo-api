import { MigrationInterface, QueryRunner } from 'typeorm';

/** What the AI proposes about the backlog. Additive only. */
export class GoalTips1790902150000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`CREATE TABLE goal_tips (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      kind text NOT NULL CHECK (kind IN ('same','done','split','drop','first')),
      goal_ids uuid[] NOT NULL,
      ask text NOT NULL,
      why text NOT NULL,
      parts jsonb,
      state text NOT NULL DEFAULT 'open' CHECK (state IN ('open','accepted','left')),
      created_at timestamptz NOT NULL DEFAULT now())`);
    await runner.query(`CREATE UNIQUE INDEX goal_tips_open ON goal_tips (kind, goal_ids) WHERE state = 'open'`);
    await runner.query('CREATE INDEX goal_tips_project ON goal_tips (project_id, state)');
  }

  async down(runner: QueryRunner) {
    await runner.query('DROP TABLE goal_tips');
  }
}
