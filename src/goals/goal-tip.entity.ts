import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';

export const TIP_KINDS = ['same', 'done', 'split', 'drop', 'first', 'group'] as const;
export type TipKind = (typeof TIP_KINDS)[number];

/** Something the AI proposes about the backlog. Only a person's answer changes a goal. */
@Entity('goal_tips')
export class GoalTip {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ name: 'project_id', type: 'uuid' }) projectId: string;
  @Column('text') kind: TipKind;
  @Column({ name: 'goal_ids', type: 'uuid', array: true }) goalIds: string[];
  @Column('text') ask: string;
  @Column('text') why: string;
  /** Titles of the smaller goals of a split; the title of the new module of a group. */
  @Column({ type: 'jsonb', nullable: true }) parts: string[] | null;
  @Column({ type: 'text', default: 'open' }) state: 'open' | 'accepted' | 'left';
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt: Date;
}
