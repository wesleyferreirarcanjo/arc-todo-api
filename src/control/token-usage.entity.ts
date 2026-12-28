import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

/**
 * Unique Arc IDE or Windows turn, or non-billable Windows session summary.
 * Provider amounts stay separate from independent estimates.
 */
@Entity('token_usage')
export class TokenUsage {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @Column({ name: 'turn_id' })
  turnId: string;

  @Index()
  @Column({ name: 'arc_todo_user_id', type: 'uuid' })
  arcTodoUserId: string;

  @Column({ name: 'control_session_id', type: 'uuid', nullable: true })
  controlSessionId: string | null;

  @Index()
  @Column({ name: 'machine_id', type: 'uuid', nullable: true })
  machineId: string | null;

  @Column({ name: 'estimated_input_tokens', type: 'int', nullable: true })
  estimatedInputTokens: number | null;

  @Column({ name: 'estimated_output_tokens', type: 'int', nullable: true })
  estimatedOutputTokens: number | null;

  @Column({ name: 'reported_input_tokens', type: 'int', nullable: true })
  reportedInputTokens: number | null;

  @Column({ name: 'reported_output_tokens', type: 'int', nullable: true })
  reportedOutputTokens: number | null;

  @Column({ name: 'cost_delta', type: 'numeric', nullable: true })
  costDelta: string | null;

  @Column({ name: 'cost_currency', type: 'varchar', nullable: true })
  costCurrency: string | null;

  /** e.g. 'arc-ide' or 'relay' */
  @Column({ name: 'source' })
  source: string;

  @Column({ name: 'execution_origin', type: 'varchar', nullable: true })
  executionOrigin: 'acp' | 'terminal' | null;

  @Column({ name: 'counter_basis', type: 'varchar', nullable: true })
  counterBasis: 'turn' | 'cumulative' | 'mixed' | null;

  @Column({ name: 'session_id', type: 'uuid', nullable: true })
  sessionId: string | null;

  @Column({ name: 'session_kind', type: 'varchar', nullable: true })
  sessionKind: string | null;

  @Column({ name: 'record_kind', type: 'varchar', nullable: true })
  recordKind: string | null;

  @Column({ name: 'occurred_at', type: 'timestamptz', nullable: true })
  occurredAt: Date | null;

  @Column({ name: 'outcome', type: 'varchar', nullable: true })
  outcome: string | null;

  @Column({ name: 'retry_count', type: 'int', nullable: true })
  retryCount: number | null;

  @Column({ name: 'error_code', type: 'varchar', nullable: true })
  errorCode: string | null;

  @Column({ name: 'stage_timings_ms', type: 'jsonb', nullable: true })
  stageTimingsMs: Record<string, number> | null;

  @Column({ name: 'run_id', type: 'varchar', nullable: true })
  runId: string | null;

  @Column({ name: 'worker_id', type: 'varchar', nullable: true })
  workerId: string | null;

  @Column({ name: 'parent_worker_id', type: 'varchar', nullable: true })
  parentWorkerId: string | null;

  @Column({ name: 'action_id', type: 'varchar', nullable: true })
  actionId: string | null;

  @Column({ name: 'role', type: 'varchar', nullable: true })
  role: string | null;

  @Column({ name: 'provider', type: 'varchar', nullable: true })
  provider: string | null;

  @Column({ name: 'model', type: 'varchar', nullable: true })
  model: string | null;

  @Column({ name: 'effort', type: 'varchar', nullable: true })
  effort: string | null;

  @Column({ name: 'category', type: 'varchar', nullable: true })
  category: string | null;

  @Column({ name: 'duration_ms', type: 'int', nullable: true })
  durationMs: number | null;

  @Column({ name: 'cached_input_tokens', type: 'int', nullable: true })
  cachedInputTokens: number | null;

  @Column({ name: 'reasoning_output_tokens', type: 'int', nullable: true })
  reasoningOutputTokens: number | null;

  @Column({ name: 'cache_write_tokens', type: 'int', nullable: true })
  cacheWriteTokens: number | null;

  @Column({ name: 'cost_provenance', type: 'varchar', nullable: true })
  costProvenance: string | null;

  @Column({ name: 'estimated_cost_usd', type: 'numeric', nullable: true })
  estimatedCostUsd: string | null;

  @Column({ name: 'pricing_version', type: 'varchar', nullable: true })
  pricingVersion: string | null;

  @Column({ name: 'pricing_reason', type: 'varchar', nullable: true })
  pricingReason: string | null;

  @Column({ name: 'complete', type: 'boolean', nullable: true })
  complete: boolean | null;

  @Column({ name: 'attempt_count', type: 'int', nullable: true })
  attemptCount: number | null;

  @Column({ name: 'error_count', type: 'int', nullable: true })
  errorCount: number | null;

  @Column({ name: 'action_count', type: 'int', nullable: true })
  actionCount: number | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;
}
