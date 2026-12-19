import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity('qa_run_events')
export class RunEvent {
  @PrimaryColumn('uuid', { name: 'run_id' }) runId: string;
  @PrimaryColumn('int') seq: number;
  @Column('uuid', { name: 'attempt_id', unique: true }) attemptId: string;
  @Column('jsonb') data: Record<string, unknown>;
}
