import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';
import { Task } from '../tasks/task.entity';
import { ProjectDesignSystem } from './project-design-system.entity';

export type DesignBoardKind = 'component' | 'page';
export type DesignBoardStatus = 'live' | 'planned';

@Entity('project_design_boards')
@Unique('UQ_project_design_boards_slug', ['designSystemId', 'slug'])
export class ProjectDesignBoard {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'design_system_id' })
  designSystemId: string;

  @Column({ type: 'text' })
  kind: DesignBoardKind;

  @Column({ type: 'text' })
  name: string;

  @Column({ type: 'text' })
  slug: string;

  @Column({ type: 'text', default: '' })
  html: string;

  @Column({ name: 'sort_order', type: 'int', default: 0 })
  sortOrder: number;

  @Column({ type: 'text', nullable: true })
  status: DesignBoardStatus | null;

  @Column({ name: 'task_id', type: 'uuid', nullable: true })
  taskId: string | null;

  @ManyToOne(() => ProjectDesignSystem, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'design_system_id' })
  designSystem: ProjectDesignSystem;

  @ManyToOne(() => Task, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'task_id' })
  task: Task | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}
