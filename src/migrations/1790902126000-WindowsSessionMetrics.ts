import { MigrationInterface, QueryRunner } from 'typeorm';

export class WindowsSessionMetrics1790902126000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      ALTER TABLE token_usage
        ADD COLUMN session_id uuid,
        ADD COLUMN session_kind varchar,
        ADD COLUMN record_kind varchar,
        ADD COLUMN occurred_at timestamptz,
        ADD COLUMN outcome varchar,
        ADD COLUMN retry_count int,
        ADD COLUMN error_code varchar,
        ADD COLUMN stage_timings_ms jsonb,
        ADD COLUMN run_id varchar,
        ADD COLUMN worker_id varchar,
        ADD COLUMN parent_worker_id varchar,
        ADD COLUMN action_id varchar,
        ADD COLUMN role varchar,
        ADD COLUMN provider varchar,
        ADD COLUMN model varchar,
        ADD COLUMN effort varchar,
        ADD COLUMN category varchar,
        ADD COLUMN duration_ms int,
        ADD COLUMN cached_input_tokens int,
        ADD COLUMN reasoning_output_tokens int,
        ADD COLUMN cache_write_tokens int,
        ADD COLUMN cost_provenance varchar,
        ADD COLUMN estimated_cost_usd numeric,
        ADD COLUMN pricing_version varchar,
        ADD COLUMN pricing_reason varchar,
        ADD COLUMN complete boolean,
        ADD COLUMN attempt_count int,
        ADD COLUMN error_count int,
        ADD COLUMN action_count int
    `);
    await runner.query(`
      CREATE INDEX "IDX_windows_session_time" ON token_usage
        (arc_todo_user_id, machine_id, session_id, occurred_at)
        WHERE session_id IS NOT NULL
    `);
    await runner.query(`
      CREATE UNIQUE INDEX "UQ_windows_summary" ON token_usage
        (arc_todo_user_id, machine_id, session_id)
        WHERE record_kind = 'summary'
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`
      ALTER TABLE token_usage
        DROP COLUMN session_id,
        DROP COLUMN session_kind,
        DROP COLUMN record_kind,
        DROP COLUMN occurred_at,
        DROP COLUMN outcome,
        DROP COLUMN retry_count,
        DROP COLUMN error_code,
        DROP COLUMN stage_timings_ms,
        DROP COLUMN run_id,
        DROP COLUMN worker_id,
        DROP COLUMN parent_worker_id,
        DROP COLUMN action_id,
        DROP COLUMN role,
        DROP COLUMN provider,
        DROP COLUMN model,
        DROP COLUMN effort,
        DROP COLUMN category,
        DROP COLUMN duration_ms,
        DROP COLUMN cached_input_tokens,
        DROP COLUMN reasoning_output_tokens,
        DROP COLUMN cache_write_tokens,
        DROP COLUMN cost_provenance,
        DROP COLUMN estimated_cost_usd,
        DROP COLUMN pricing_version,
        DROP COLUMN pricing_reason,
        DROP COLUMN complete,
        DROP COLUMN attempt_count,
        DROP COLUMN error_count,
        DROP COLUMN action_count
    `);
  }
}
