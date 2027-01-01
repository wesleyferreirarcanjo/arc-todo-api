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
import { Organization } from '../organizations/organization.entity';
import { Task } from '../tasks/task.entity';
import { User } from '../users/user.entity';
import { ProjectMember } from './project-member.entity';

@Entity('projects')
export class Project {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'organization_id' })
  organizationId: string;

  @Column()
  name: string;

  @Column({ type: 'text', nullable: true })
  description: string | null;

  @Column({ type: 'varchar', length: 7, default: '#737373' })
  color: string;

  @Column({ type: 'varchar', length: 3, unique: true })
  acronym: string;

  @Column({ name: 'verification_policy', type: 'jsonb', nullable: true, select: false })
  verificationPolicy: import('../qa-runs/verification-policy').Policy | null;

  @Column({ name: 'next_task_number', type: 'int', default: 1 })
  nextTaskNumber: number;

  @Column({ name: 'default_assignee_id', type: 'uuid', nullable: true })
  defaultAssigneeId: string | null;

  /** When the project moved to goals; null while it is on the old board. */
  @Column({ name: 'goals_since', type: 'timestamptz', nullable: true })
  goalsSince: Date | null;

  /** Model and effort per AI tool, over what each person set. */
  @Column({ name: 'agent_models', type: 'jsonb', nullable: true, select: false })
  agentModels: import('../goals/agent-models.util').AgentModels | null;

  @ManyToOne(() => Organization, (organization) => organization.projects, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'organization_id' })
  organization: Organization;

  @OneToMany(() => Task, (task) => task.project)
  tasks: Task[];

  @OneToMany(() => ProjectMember, (member) => member.project)
  members: ProjectMember[];

  @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'default_assignee_id' })
  defaultAssignee: User | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}
