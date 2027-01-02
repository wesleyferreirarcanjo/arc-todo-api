import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';
import { Project } from '../projects/project.entity';
import { User } from '../users/user.entity';
import type { AgentRunMessage } from './agent-runs.util';

/** One MCP agent session working in one project (BR-AGENT-01). */
@Entity('agent_runs')
@Unique('UQ_agent_runs_user_session_project', ['userId', 'mcpSessionId', 'projectId', 'agentName', 'label'])
@Index('IDX_agent_runs_project_seen', ['projectId', 'lastSeenAt'])
@Unique('UQ_agent_runs_signal_hash', ['signalHash'])
export class AgentRun {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId: string;

  @Column({ name: 'project_id', type: 'uuid' })
  projectId: string;

  @Column({ name: 'mcp_session_id', type: 'text' })
  mcpSessionId: string;

  @Column({ name: 'agent_name', type: 'text' })
  agentName: string;

  @Column({ name: 'last_tool', type: 'text' })
  lastTool: string;

  @Column({ name: 'task_id', type: 'uuid', nullable: true })
  taskId: string | null;

  @Column({ name: 'design_page_id', type: 'uuid', nullable: true })
  designPageId: string | null;

  @Column({ type: 'jsonb', default: () => `'[]'` })
  messages: AgentRunMessage[];

  @Column({ name: 'started_at', type: 'timestamptz' })
  startedAt: Date;

  @Column({ name: 'last_seen_at', type: 'timestamptz' })
  lastSeenAt: Date;

  @Column({ name: 'ended_at', type: 'timestamptz', nullable: true })
  endedAt: Date | null;

  /** sha256 of the key that may send signs for this run; each take makes a new one. */
  @Column({ name: 'signal_hash', type: 'text', nullable: true })
  signalHash: string | null;

  /** Millisecond time of the newest sign. */
  @Column({ name: 'signal_seq', type: 'bigint', nullable: true })
  signalSeq: string | null;

  @Column({ name: 'signal_at', type: 'timestamptz', nullable: true })
  signalAt: Date | null;

  @Column({ name: 'end_kind', type: 'text', nullable: true })
  endKind: 'ended' | 'lost' | null;

  /** Tells apart the helpers of one session; '' for the session itself. */
  @Column({ type: 'text', default: '' })
  label: string;

  /** The goal job this run holds; the goal itself during a second check. */
  @Column({ name: 'job_id', type: 'uuid', nullable: true })
  jobId: string | null;

  @Column({ type: 'text', nullable: true })
  state: 'working' | 'waiting' | 'needs_you' | 'stuck' | 'done' | null;

  @Column({ type: 'text', nullable: true })
  step: string | null;

  @Column({ type: 'text', nullable: true })
  reason: string | null;

  /** Goals where this run finished a job: it cannot be their second check. */
  @Column({ name: 'built_goal_ids', type: 'uuid', array: true, default: '{}' })
  builtGoalIds: string[];

  /** Title of the row in `jobId`, filled before the run is sent out. Not a column. */
  jobTitle?: string | null;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user: User;

  @ManyToOne(() => Project, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'project_id' })
  project: Project;
}
