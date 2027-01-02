import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';

/** What an agent left on a goal for the next one, or for the person. */
@Entity('goal_notes')
export class GoalNote {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ name: 'task_id', type: 'uuid' }) taskId: string;
  @Column('text') kind: 'handoff' | 'step' | 'reply' | 'learned';
  @Column({ type: 'text', nullable: true }) agent: string | null;
  @Column('jsonb') body: Record<string, unknown>;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt: Date;
}
