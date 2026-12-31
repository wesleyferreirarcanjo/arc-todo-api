import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

export interface LineProof {
  text: string;
  url?: string;
  evidenceId?: string;
  by: string;
}

/** One "done when" line of a goal. */
@Entity('goal_lines')
export class GoalLine {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ name: 'task_id', type: 'uuid' }) taskId: string;
  @Column('int') position: number;
  @Column('text') text: string;
  @Column({ default: false }) done: boolean;
  @Column({ type: 'jsonb', nullable: true }) proof: LineProof | null;
  @Column({ type: 'text', default: 'goal' }) source: 'goal' | 'import';
}
