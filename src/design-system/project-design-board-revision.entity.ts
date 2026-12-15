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

@Entity('project_design_board_revisions')
export class ProjectDesignBoardRevision {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'board_id' })
  boardId: string;

  @Column({ type: 'text' })
  html: string;

  @Column({ name: 'author_id', type: 'uuid', nullable: true })
  authorId: string | null;

  @ManyToOne(() => ProjectDesignBoard, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'board_id' })
  board: ProjectDesignBoard;

  @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'author_id' })
  author: User | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;
}
