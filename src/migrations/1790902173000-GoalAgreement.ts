import { MigrationInterface, QueryRunner } from 'typeorm';

/** The agreement of a goal, the rules its steps change and the notes of what was learned. */
export class GoalAgreement1790902173000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`ALTER TABLE tasks
      ADD goal_agreement jsonb NOT NULL DEFAULT '[]',
      ADD job_rules text[] NOT NULL DEFAULT '{}',
      ADD goal_started_at timestamptz`);
    await runner.query(`UPDATE tasks SET goal_started_at = created_at WHERE goal_stage = 'running' AND parent_task_id IS NULL`);
    await runner.query(`ALTER TABLE goal_notes DROP CONSTRAINT goal_notes_kind_check,
      ADD CONSTRAINT goal_notes_kind_check CHECK (kind IN ('handoff','step','reply','learned'))`);
  }

  async down(runner: QueryRunner) {
    await runner.query(`DELETE FROM goal_notes WHERE kind = 'learned'`);
    await runner.query(`ALTER TABLE goal_notes DROP CONSTRAINT goal_notes_kind_check,
      ADD CONSTRAINT goal_notes_kind_check CHECK (kind IN ('handoff','step','reply'))`);
    await runner.query('ALTER TABLE tasks DROP goal_agreement, DROP job_rules, DROP goal_started_at');
  }
}
