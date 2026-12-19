import {
  Column,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  CreateDateColumn,
} from 'typeorm';

export interface Delivery {
  repository: string;
  environmentRef: string;
  requestId: string;
  sourceRevision: string;
  stage: 'development' | 'deployment' | 'rollback';
  buildRef?: string;
  changedRefs: { ref: string; fingerprint: string | null }[];
}

@Entity('workflow_impacts')
@Index(['projectId', 'requestId'], { unique: true })
@Index(['projectId', 'environmentRef', 'repository', 'seq'])
export class Impact {
  @PrimaryGeneratedColumn('increment') seq: number;
  @Column('uuid', { default: () => 'uuid_generate_v4()', unique: true })
  id: string;
  @Column('uuid', { name: 'project_id' }) projectId: string;
  @Column('text', { name: 'request_id' }) requestId: string;
  @Column('text', { name: 'environment_ref' }) environmentRef: string;
  @Column('text') repository: string;
  @Column('int', { name: 'restored_from', nullable: true }) restoredFrom:
    number | null;
  @Column('jsonb') delivery: Delivery;
  @Column('jsonb') snapshot: Delivery['changedRefs'];
  @Column('jsonb') affected: {
    workflowId: string;
    revision: number;
    stepIds: string[];
  }[];
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}

@Entity('workflow_impact_reviews')
@Index(['revisionId', 'environmentRef', 'buildRef'], { unique: true })
export class ImpactReview {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column('uuid', { name: 'revision_id' }) revisionId: string;
  @Column('text', { name: 'environment_ref' }) environmentRef: string;
  @Column('text', { name: 'build_ref' }) buildRef: string;
  @Column('uuid', { name: 'run_id' }) runId: string;
  @Column('int') through: number;
}
