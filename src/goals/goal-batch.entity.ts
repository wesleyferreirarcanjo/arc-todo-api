import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';
import type { StartTool } from './start-text.util';

/** Goals picked to start together. An agent takes a batch once. */
@Entity('goal_batches')
export class GoalBatch {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ name: 'project_id', type: 'uuid' }) projectId: string;
  @Column({ name: 'task_ids', type: 'uuid', array: true }) taskIds: string[];
  @Column({ type: 'text' }) tool: StartTool;
  @Column({ type: 'int' }) agents: number;
  @Column({ name: 'created_by_id', type: 'uuid' }) createdById: string;
  @Column({ name: 'taken_at', type: 'timestamptz', nullable: true }) takenAt: Date | null;
  /** The agent and person that took it, for the refusal of a second take. */
  @Column({ name: 'taken_by', type: 'text', nullable: true }) takenBy: string | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt: Date;
}
