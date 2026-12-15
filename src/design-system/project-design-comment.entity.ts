import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { User } from '../users/user.entity';
import { ProjectDesignBoard } from './project-design-board.entity';

export type DesignCommentStatus = 'open' | 'resolved';

const numeric = { to: (v: number) => v, from: (v: string) => Number(v) };

@Entity('project_design_comments')
export class ProjectDesignComment {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'board_id' })
  boardId: string;

  @Column({ type: 'int' })
  breakpoint: number;

  @Column({
    name: 'x_pct',
    type: 'numeric',
    precision: 5,
    scale: 2,
    transformer: numeric,
  })
  xPct: number;

  @Column({
    name: 'y_pct',
    type: 'numeric',
    precision: 5,
    scale: 2,
    transformer: numeric,
  })
  yPct: number;

  @Column({ type: 'text' })
  body: string;

  @Column({ name: 'author_id', type: 'uuid', nullable: true })
  authorId: string | null;

  @Column({ type: 'text', default: 'open' })
  status: DesignCommentStatus;

  @Column({ name: 'resolution_note', type: 'text', nullable: true })
  resolutionNote: string | null;

  @Column({ name: 'resolved_by', type: 'uuid', nullable: true })
  resolvedBy: string | null;

  @Column({ name: 'resolved_at', type: 'timestamptz', nullable: true })
  resolvedAt: Date | null;

  @ManyToOne(() => ProjectDesignBoard, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'board_id' })
  board: ProjectDesignBoard;

  @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'author_id' })
  author: User | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;
}
