import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { User } from '../users/user.entity';
import { ProjectDesign } from './project-design.entity';

export type DesignPageKind = 'components' | 'screen';
export type DesignReviewStatus = 'none' | 'approved' | 'changes_requested';

@Entity('project_design_pages')
export class ProjectDesignPage {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'design_id', type: 'uuid' })
  designId: string;

  @Column({ name: 'folder_id', type: 'uuid', nullable: true })
  folderId: string | null;

  @Column({ type: 'text' })
  name: string;

  @Column({ type: 'text' })
  kind: DesignPageKind;

  @Column({ name: 'sort_order', type: 'int', default: 0 })
  sortOrder: number;

  @Column({ type: 'jsonb', default: () => `'{"schema":1,"nodes":[]}'` })
  doc: Record<string, unknown>;

  @Column({ type: 'int', default: 1 })
  version: number;

  @Column({ name: 'updated_by', type: 'uuid', nullable: true })
  updatedBy: string | null;

  /** Agent product name of the last ops write; null after a person's save. */
  @Column({ name: 'updated_by_agent', type: 'text', nullable: true })
  updatedByAgent: string | null;

  @Column({ name: 'updated_task_ref', type: 'text', nullable: true })
  updatedTaskRef: string | null;

  @Column({ name: 'review_status', type: 'text', default: 'none' })
  reviewStatus: DesignReviewStatus;

  @Column({ name: 'review_note', type: 'text', nullable: true })
  reviewNote: string | null;

  @Column({ name: 'reviewed_version', type: 'int', nullable: true })
  reviewedVersion: number | null;

  @Column({ name: 'reviewed_by', type: 'uuid', nullable: true })
  reviewedBy: string | null;

  @Column({ name: 'reviewed_at', type: 'timestamptz', nullable: true })
  reviewedAt: Date | null;

  @ManyToOne(() => ProjectDesign, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'design_id' })
  design: ProjectDesign;

  @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'updated_by' })
  updatedByUser: User | null;

  @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'reviewed_by' })
  reviewedByUser: User | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}
