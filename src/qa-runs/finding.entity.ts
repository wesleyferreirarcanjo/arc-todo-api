import type { Comparison } from './diagnosis';
import { Column, Entity, Index, PrimaryColumn, UpdateDateColumn } from 'typeorm';

@Entity('qa_findings')
export class QaFinding {
  @PrimaryColumn('uuid', { name: 'finding_id' }) findingId: string;
  @Index() @Column('uuid', { name: 'run_id' }) runId: string;
  @Index() @Column('text', { nullable: true }) key: string | null;
  @Column('uuid', { name: 'report_id', nullable: true }) reportId: string | null;
  @Column('text') status: 'queued' | 'pending' | 'created' | 'linked' | 'deferred' | 'dismissed';
  @Column('jsonb') audit: {
    decision: string;
    userId: string;
    projectId: string;
    sourceBinding?: string;
    branchId?: string;
    threshold?: number;
    classification?: string;
    reason?: string;
    routingReason?: string;
    comparison?: Comparison;
  };
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt: Date;
}
