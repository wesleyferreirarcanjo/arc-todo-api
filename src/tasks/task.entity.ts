import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Project } from '../projects/project.entity';
import { User } from '../users/user.entity';
import { TaskCriticity, TaskStatus } from './task.enums';
import type { GoalStage, Place, Size } from '../goals/goal-stage.util';
import type { GoalKind } from '../goals/dto/goal.dto';

@Entity('tasks')
export class Task {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  title: string;

  @Column({ type: 'text', nullable: true })
  description: string | null;

  @Column({ name: 'business_description', type: 'text', nullable: true })
  businessDescription: string | null;

  @Column({ name: 'plan_code_description', type: 'text', nullable: true })
  planCodeDescription: string | null;

  @Column({ name: 'test_description', type: 'text', nullable: true })
  testDescription: string | null;

  @Column({
    type: 'enum',
    enum: TaskStatus,
    default: TaskStatus.TODO,
  })
  status: TaskStatus;

  @Column({
    type: 'enum',
    enum: TaskCriticity,
    default: TaskCriticity.MEDIUM,
  })
  criticity: TaskCriticity;

  @Column({ name: 'due_date', type: 'timestamptz', nullable: true })
  dueDate: Date | null;

  @Column({ name: 'project_id' })
  projectId: string;

  @Column({ name: 'created_by_id', nullable: true })
  createdById: string | null;

  @Column({ name: 'assignee_id', type: 'uuid', nullable: true })
  assigneeId: string | null;

  @Column({ name: 'parent_task_id', nullable: true })
  parentTaskId: string | null;

  @Column({ name: 'task_number', type: 'int' })
  taskNumber: number;

  @Column({ name: 'archived_in_cycle_id', type: 'uuid', nullable: true })
  archivedInCycleId: string | null;

  @Column({ type: 'varchar', length: 32, default: 'other' })
  category: string;

  @Column({ type: 'jsonb', default: {} })
  metadata: Record<string, unknown>;

  @Column({ name: 'is_bug', default: false })
  isBug: boolean;

  @Column({ name: 'bug_reason', type: 'text', nullable: true })
  bugReason: string | null;

  @Column({ name: 'bugged_at', type: 'timestamptz', nullable: true })
  buggedAt: Date | null;

  @Column({ name: 'bugged_by_id', type: 'uuid', nullable: true })
  buggedById: string | null;

  @Column({ name: 'qa_checklist_state', type: 'jsonb', default: {} })
  qaChecklistState: Record<string, unknown>;

  // Goal fields. A card without a parent is a goal, a child card is a job.
  @Column({ name: 'goal_stage', type: 'text', default: 'backlog' })
  goalStage: GoalStage;

  @Column({ name: 'goal_place', type: 'text', nullable: true })
  goalPlace: Place | null;

  @Column({ name: 'goal_size', type: 'text', nullable: true })
  goalSize: Size | null;

  /** Never 'bug': that is `isBug`. */
  @Column({ name: 'goal_kind', type: 'text', nullable: true })
  goalKind: Exclude<GoalKind, 'goal' | 'bug'> | null;

  @Column({ name: 'goal_position', type: 'double precision', nullable: true })
  goalPosition: number | null;

  @Column({ name: 'goal_objective', type: 'text', nullable: true })
  goalObjective: string | null;

  @Column({ name: 'goal_limits', type: 'jsonb', default: [] })
  goalLimits: string[];

  @Column({ name: 'system_id', type: 'uuid', nullable: true })
  systemId: string | null;

  @Column({ name: 'feature_id', type: 'uuid', nullable: true })
  featureId: string | null;

  @Column({ name: 'after_ids', type: 'uuid', array: true, default: '{}' })
  afterIds: string[];

  @Column({ type: 'text', array: true, default: '{}' })
  touches: string[];

  /** How many agents the goal was planned for; null when the AI did not say. */
  @Column({ name: 'goal_agents', type: 'smallint', nullable: true })
  goalAgents: number | null;

  /** Who decides each point, agreed before the helpers start. `owner` is 'person', 'lead' or a step's id. */
  @Column({ name: 'goal_agreement', type: 'jsonb', default: [] })
  goalAgreement: { text: string; owner: string }[];

  /** When an agent first took the goal; cleared when done. The earliest owns a rule two goals name. */
  @Column({ name: 'goal_started_at', type: 'timestamptz', nullable: true })
  goalStartedAt: Date | null;

  /** Ids of the written rules a step will change. */
  @Column({ name: 'job_rules', type: 'text', array: true, default: '{}' })
  jobRules: string[];

  @Column({ name: 'goal_suggestion', type: 'jsonb', nullable: true })
  goalSuggestion: { place: Place; size: Size; systemId?: string; featureId?: string; why: string } | null;

  @Column({ name: 'added_by', type: 'text', default: 'person' })
  addedBy: 'person' | 'ai';

  @Column({ name: 'job_steps', type: 'jsonb', default: [] })
  jobSteps: string[];

  @Column({ name: 'job_step_at', type: 'int', nullable: true })
  jobStepAt: number | null;

  @Column({ name: 'held_by_run_id', type: 'uuid', nullable: true })
  heldByRunId: string | null;

  @Column({ name: 'held_until', type: 'timestamptz', nullable: true })
  heldUntil: Date | null;

  @Column({ default: false })
  stopped: boolean;

  @ManyToOne(() => Task, (task) => task.subtasks, {
    onDelete: 'CASCADE',
    nullable: true,
  })
  @JoinColumn({ name: 'parent_task_id' })
  parentTask: Task | null;

  @OneToMany(() => Task, (task) => task.parentTask)
  subtasks: Task[];

  @ManyToOne(() => Project, (project) => project.tasks, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'project_id' })
  project: Project;

  @ManyToOne(() => User, (user) => user.createdTasks, {
    onDelete: 'SET NULL',
    nullable: true,
  })
  @JoinColumn({ name: 'created_by_id' })
  createdBy: User | null;

  @ManyToOne(() => User, (user) => user.assignedTasks, {
    onDelete: 'SET NULL',
    nullable: true,
  })
  @JoinColumn({ name: 'assignee_id' })
  assignee: User | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}
