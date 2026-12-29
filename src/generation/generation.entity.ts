import { Column, Entity, PrimaryColumn } from 'typeorm';
import type { PlanInput } from './plan';

@Entity('generation_jobs')
export class GenerationJob {
  @PrimaryColumn('uuid') id: string;
  @Column('uuid', { name: 'owner_id' }) ownerId: string;
  @Column('uuid', { name: 'project_id' }) projectId: string;
  @Column('int') revision: number;
  @Column('text') state: string;
  @Column('jsonb') plan: PlanInput;
  @Column('timestamptz', { name: 'created_at', default: () => 'now()' }) createdAt: Date;
}

@Entity('generation_units')
export class GenerationUnit {
  @PrimaryColumn('uuid', { name: 'job_id' }) jobId: string;
  @PrimaryColumn('text', { name: 'unit_id' }) unitId: string;
  @Column('text') fingerprint: string;
  @Column('text') state: string;
  @Column('int') revision: number;
  @Column('int') attempts: number;
  @Column('jsonb', { name: 'depends_on' }) dependsOn: string[];
  @Column('jsonb', { name: 'result_hashes' }) resultHashes: Record<string, string>;
  @Column('uuid', { nullable: true }) lease: string | null;
  @Column('text', { name: 'worker_id', nullable: true }) workerId: string | null;
  @Column('timestamptz', { name: 'expires_at', nullable: true }) expiresAt: Date | null;
  @Column('jsonb', { nullable: true }) usage: Record<string, number> | null;
  @Column('text', { nullable: true }) decision: string | null;
}
