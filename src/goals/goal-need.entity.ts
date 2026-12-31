import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';

/** Something a goal needs from a person: a decision or an approval. */
@Entity('goal_needs')
export class GoalNeed {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ name: 'task_id', type: 'uuid' }) taskId: string;
  @Column('text') kind: 'decide' | 'approve';
  @Column({ type: 'text', default: 'open' }) state: 'open' | 'answered' | 'withdrawn';
  @Column('jsonb') body: Record<string, unknown>;
  @Column({ type: 'jsonb', nullable: true }) answer: Record<string, unknown> | null;
  @Column({ name: 'asked_by', type: 'text', nullable: true }) askedBy: string | null;
  @Column({ name: 'answered_by_id', type: 'uuid', nullable: true }) answeredById: string | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt: Date;
  @Column({ name: 'answered_at', type: 'timestamptz', nullable: true }) answeredAt: Date | null;
  /** Set when an agent first read the answer; from then on it cannot be undone. */
  @Column({ name: 'read_at', type: 'timestamptz', nullable: true, select: false, insert: false, update: false }) readAt: Date | null;
}
