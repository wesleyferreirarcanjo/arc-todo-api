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
  ReviewAgentState,
  ReviewEventItem,
  ReviewRequestItem,
} from './design-review.util';
import { ProjectDesign } from './project-design.entity';

/**
 * One agent connection per design and person (#arc-1061, BR-DESIGN-13): the pairing, the request
 * inbox for every page, Accept/Reject outcomes for the agent, and the agent's own status line.
 */
@Entity('project_design_review_sessions')
@Unique('UQ_project_design_review_sessions_design_user', ['designId', 'userId'])
export class ProjectDesignReviewSession {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'design_id', type: 'uuid' })
  designId: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId: string;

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

  /** Shared counter for requests and events. */
  @Column({ type: 'int', default: 0 })
  seq: number;

  /** Highest seq the agent has pulled. */
  @Column({ name: 'agent_cursor', type: 'int', default: 0 })
  agentCursor: number;

  @Column({ type: 'jsonb', default: () => "'[]'" })
  requests: ReviewRequestItem[];

  @Column({ type: 'jsonb', default: () => "'[]'" })
  events: ReviewEventItem[];

  @Column({ name: 'agent_state', type: 'text', nullable: true })
  agentState: ReviewAgentState | null;

  @Column({ name: 'agent_message', type: 'text', nullable: true })
  agentMessage: string | null;

  @Column({ name: 'agent_message_at', type: 'timestamptz', nullable: true })
  agentMessageAt: Date | null;

  @ManyToOne(() => ProjectDesign, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'design_id' })
  design: ProjectDesign;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user: User;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}
