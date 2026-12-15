import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';
import { ProjectDesignPage } from './project-design-page.entity';
import { ProjectDesign } from './project-design.entity';

@Entity('project_design_components')
export class ProjectDesignComponent {
  /** Client-generated uuid, also stored as `mainComponentId` on the main node. */
  @PrimaryColumn('uuid')
  id: string;

  @Column({ name: 'design_id', type: 'uuid' })
  designId: string;

  @Column({ type: 'text' })
  name: string;

  @Column({ type: 'text', default: '' })
  path: string;

  @Column({ name: 'main_page_id', type: 'uuid', nullable: true })
  mainPageId: string | null;

  @Column({ name: 'main_node_id', type: 'text', nullable: true })
  mainNodeId: string | null;

  @Column({ type: 'jsonb' })
  tree: Record<string, unknown>;

  @Column({ name: 'deleted_at', type: 'timestamptz', nullable: true })
  deletedAt: Date | null;

  @ManyToOne(() => ProjectDesign, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'design_id' })
  design: ProjectDesign;

  @ManyToOne(() => ProjectDesignPage, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'main_page_id' })
  mainPage: ProjectDesignPage | null;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}
