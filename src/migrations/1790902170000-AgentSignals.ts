import { MigrationInterface, QueryRunner } from 'typeorm';

/** The signs an agent's computer sends about its run, apart from the calls to Arc Todo tools. */
export class AgentSignals1790902170000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`ALTER TABLE agent_runs
      ADD signal_hash text,
      ADD signal_seq bigint,
      ADD signal_at timestamptz,
      ADD end_kind text CHECK (end_kind IN ('ended','lost')),
      ADD CONSTRAINT "UQ_agent_runs_signal_hash" UNIQUE (signal_hash)`);
  }

  async down(runner: QueryRunner) {
    await runner.query(`ALTER TABLE agent_runs
      DROP CONSTRAINT "UQ_agent_runs_signal_hash",
      DROP signal_hash, DROP signal_seq, DROP signal_at, DROP end_kind`);
  }
}
