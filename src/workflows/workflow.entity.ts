import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryColumn,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';

export interface WorkflowScreen {
  id: string;
  version: number;
  description: string;
  maskedImageRef?: string;
}

export const actions = [
  'navigate',
  'click',
  'fill',
  'select',
  'check',
  'assert',
  'wait',
  'manual',
  'pass',
  'fail',
] as const;
export interface WorkflowDraft {
  expectedFailure?: {
    stepId: string;
    errorCode: 'api-check' | 'text' | 'missing';
    observedValue?: string;
  };
  module: string;
  journey: string;
  entry: string;
  screens: WorkflowScreen[];
  steps: {
    id: string;
    action: (typeof actions)[number];
    target: string;
    /** Sample text that a fill step types. Never a secret. */
    value?: string;
    screenId: string;
    dependencies?: { repository: string; ref: string; fingerprint: string }[];
    preconditions: string[];
    outcome: { expected: string[]; forbidden: string[]; deadlineMs: number };
    checkpoint: 'none' | 'manual' | 'automatic';
    requiresAi: boolean;
    onTargetChange?: 'stop' | 'manual';
    includeInClef?: boolean;
    sideEffects: string[];
  }[];
  edges: { from: string; to: string; condition: string; maxVisits?: number }[];
  personaRefs: string[];
  environmentRef: string;
  setupRef: string;
  mode: 'offline' | 'assisted' | 'autonomous';
  budgets: { maxSteps: number; timeoutMs: number };
  provenance: string;
}

// Workflows exist on their own; workflow_projects links them to any number of projects.
@Entity('workflows')
export class Workflow {
  @PrimaryColumn('uuid') id!: string;
  @Column('int', { name: 'latest_revision', default: 0 })
  latestRevision!: number;
  @Column('int', { name: 'published_revision', nullable: true })
  publishedRevision!: number | null;
}

@Entity('workflow_projects')
export class WorkflowProject {
  @PrimaryColumn('uuid', { name: 'workflow_id' }) workflowId!: string;
  @PrimaryColumn('uuid', { name: 'project_id' }) projectId!: string;
}

@Entity('workflow_revisions')
@Unique(['workflowId', 'revision'])
export class WorkflowRevision {
  @PrimaryGeneratedColumn('uuid') id!: string;
  /** Project the revision was read through (not stored); runs and maps check it. */
  projectId?: string;
  @Column('uuid', { name: 'workflow_id' }) workflowId!: string;
  @Column('int') revision!: number;
  @Column('uuid', { name: 'author_id', nullable: true }) authorId!:
    string | null;
  @Column('jsonb') draft!: WorkflowDraft;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

/** Immutable screen versions per scope: the saving project, or the workflow for standalone saves. */
@Entity('workflow_screens')
export class WorkflowScreenVersion {
  @PrimaryColumn('uuid', { name: 'scope_id' }) scopeId!: string;
  @PrimaryColumn('text') id!: string;
  @PrimaryColumn('int') version!: number;
  @Column('uuid', { name: 'author_id', nullable: true }) authorId!:
    string | null;
  @Column('text') description!: string;
  @Column('text', { name: 'masked_image_ref', nullable: true })
  maskedImageRef!: string | null;
}
