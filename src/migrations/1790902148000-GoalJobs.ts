import { MigrationInterface, QueryRunner } from 'typeorm';

/** One run for each helper, and what the run that holds a goal job last reported. */
export class GoalJobs1790902148000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`ALTER TABLE agent_runs
      ADD state text CHECK (state IN ('working','waiting','needs_you','stuck','done')),
      ADD step text,
      ADD reason text,
      ADD label text NOT NULL DEFAULT '',
      ADD job_id uuid,
      ADD built_goal_ids uuid[] NOT NULL DEFAULT '{}'`);
    await runner.query(`ALTER TABLE agent_runs
      DROP CONSTRAINT "UQ_agent_runs_user_session_project",
      ADD CONSTRAINT "UQ_agent_runs_user_session_project"
        UNIQUE (user_id, mcp_session_id, project_id, agent_name, label)`);
  }

  async down(runner: QueryRunner) {
    // Helper runs would break the old key; they are only live state.
    await runner.query(`DELETE FROM agent_runs WHERE label <> ''`);
    await runner.query(`ALTER TABLE agent_runs
      DROP CONSTRAINT "UQ_agent_runs_user_session_project",
      DROP state, DROP step, DROP reason, DROP label, DROP job_id, DROP built_goal_ids,
      ADD CONSTRAINT "UQ_agent_runs_user_session_project" UNIQUE (user_id, mcp_session_id, project_id)`);
  }
}
