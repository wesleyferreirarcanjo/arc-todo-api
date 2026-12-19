import { MigrationInterface, QueryRunner } from 'typeorm';

export class AgentRuns1790902119000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`CREATE TABLE agent_runs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      mcp_session_id text NOT NULL,
      agent_name text NOT NULL,
      last_tool text NOT NULL,
      task_id uuid NULL,
      design_page_id uuid NULL,
      messages jsonb NOT NULL DEFAULT '[]',
      started_at timestamptz NOT NULL,
      last_seen_at timestamptz NOT NULL,
      ended_at timestamptz NULL,
      CONSTRAINT "UQ_agent_runs_user_session_project" UNIQUE (user_id, mcp_session_id, project_id))`);
    await q.query(
      'CREATE INDEX "IDX_agent_runs_project_seen" ON agent_runs (project_id, last_seen_at)',
    );
  }

  async down(q: QueryRunner) {
    await q.query('DROP TABLE agent_runs');
  }
}
