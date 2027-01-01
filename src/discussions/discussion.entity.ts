import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { Answers, Block } from './discussion-blocks.util';

/** A page of typed blocks an AI wrote, plus the person's answers. */
@Entity('project_discussions')
export class ProjectDiscussion {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ name: 'project_id', type: 'uuid' }) projectId: string;
  @Column({ name: 'system_id', type: 'uuid', nullable: true }) systemId: string | null;
  @Column({ name: 'task_ids', type: 'uuid', array: true, default: () => "'{}'" }) taskIds: string[];
  /** The first page of a discussion with several; null on that first page. */
  @Column({ name: 'thread_id', type: 'uuid', nullable: true }) threadId: string | null;
  @Column('text') title: string;
  @Column('jsonb') blocks: Block[];
  @Column({ type: 'int', default: 1 }) revision: number;
  @Column({ type: 'jsonb', default: () => "'{}'" }) answers: Answers;
  @Column({ type: 'text', default: 'open' }) state: 'open' | 'answered' | 'closed';
  @Column({ name: 'created_by_id', type: 'uuid', nullable: true }) createdById: string | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt: Date;
}
