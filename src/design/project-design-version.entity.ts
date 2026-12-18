import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { User } from '../users/user.entity';
import { ProjectDesignPage } from './project-design-page.entity';

@Entity('project_design_versions')
export class ProjectDesignVersion {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'page_id', type: 'uuid' })
  pageId: string;

  @Column({ type: 'text', nullable: true })
  name: string | null;

  @Column({ type: 'boolean' })
  auto: boolean;

  @Column({ type: 'jsonb' })
  doc: Record<string, unknown>;

  @Column({ name: 'page_version', type: 'int' })
  pageVersion: number;

  @Column({ name: 'author_id', type: 'uuid', nullable: true })
  authorId: string | null;

  @Column({ name: 'agent_name', type: 'text', nullable: true })
  agentName: string | null;

  @Column({ name: 'task_ref', type: 'text', nullable: true })
  taskRef: string | null;

  @ManyToOne(() => ProjectDesignPage, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'page_id' })
  page: ProjectDesignPage;

  @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'author_id' })
  author: User | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;
}
