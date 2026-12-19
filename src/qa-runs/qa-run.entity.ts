import { Column, Entity, Index, PrimaryColumn } from 'typeorm';
import type { RunState } from './runner';

@Entity('qa_runs')
@Index(['projectId', 'userId', 'requestId', 'position'], { unique: true })
export class QaRun {
  @PrimaryColumn('uuid') id: string;
  @Column({ type: 'uuid', name: 'project_id' }) projectId: string;
  @Column({ type: 'uuid', name: 'user_id' }) userId: string;
  @Column({ name: 'request_id' }) requestId: string;
  @Column() position: number;
  @Column() fingerprint: string;
  @Column({ type: 'timestamptz', name: 'created_at' }) createdAt: Date;
  @Column() active: boolean;
  @Column('jsonb') state: RunState;
}
