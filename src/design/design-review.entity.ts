import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';
import { User } from '../users/user.entity';
import type {
  ReviewProposalItem,
  ReviewRequestItem,
} from './design-review.util';
import { ProjectDesignPage } from './project-design-page.entity';

/** One private review session per page and person (#arc-1025). Never part of the page doc. */
@Entity('project_design_reviews')
@Unique('UQ_project_design_reviews_page_user', ['pageId', 'userId'])
export class ProjectDesignReview {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'page_id', type: 'uuid' })
  pageId: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId: string;

  /** Client-owned review state: pins, request, branches and changes. */
  @Column({ type: 'jsonb', default: () => "'{}'" })
  state: Record<string, unknown>;

  @Column({ type: 'int', default: 1 })
  revision: number;

  @Column({ name: 'pair_code_hash', type: 'text', nullable: true })
  pairCodeHash: string | null;

  @Column({ name: 'pair_expires_at', type: 'timestamptz', nullable: true })
  pairExpiresAt: Date | null;

  @Column({ name: 'session_id', type: 'uuid', nullable: true })
  sessionId: string | null;

  @Column({ name: 'agent_name', type: 'text', nullable: true })
  agentName: string | null;

  @Column({ name: 'paired_at', type: 'timestamptz', nullable: true })
  pairedAt: Date | null;

  @Column({ type: 'int', default: 0 })
  seq: number;

  /** Highest request seq the agent has pulled. */
  @Column({ name: 'agent_cursor', type: 'int', default: 0 })
  agentCursor: number;

  @Column({ type: 'jsonb', default: () => "'[]'" })
  requests: ReviewRequestItem[];

  @Column({ type: 'jsonb', default: () => "'[]'" })
  proposals: ReviewProposalItem[];

  @ManyToOne(() => ProjectDesignPage, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'page_id' })
  page: ProjectDesignPage;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user: User;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}
