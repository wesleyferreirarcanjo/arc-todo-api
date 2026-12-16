import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  OneToOne,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Project } from '../projects/project.entity';
import type { ProductLink } from './product-record.util';

/** One row per project: the Product revision every conditional write checks. */
@Entity('project_products')
export class ProjectProduct {
  @PrimaryColumn({ name: 'project_id', type: 'uuid' })
  projectId: string;

  @Column({ type: 'integer', default: 0 })
  revision: number;

  @OneToOne(() => Project, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'project_id' })
  project: Project;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}

/** A Product record keyed by a stable, project-local id. */
@Entity('project_product_records')
export class ProductRecord {
  @PrimaryColumn({ name: 'project_id', type: 'uuid' })
  projectId: string;

  @PrimaryColumn({ type: 'text' })
  id: string;

  @Column({ type: 'text' })
  kind: string;

  @Column({ name: 'parent_id', type: 'text', nullable: true })
  parentId: string | null;

  @Column({ type: 'text' })
  title: string;

  @Column({ type: 'text', default: '' })
  summary: string;

  @Column({ type: 'jsonb', default: () => "'[]'" })
  links: ProductLink[];

  @Column({ type: 'jsonb', default: () => "'{}'" })
  body: Record<string, unknown>;

  @Column({ type: 'text' })
  hash: string;

  @Column({ name: 'search_text', type: 'text', default: '', select: false })
  searchText: string;

  @Column({ name: 'updated_by', type: 'uuid', nullable: true })
  updatedBy: string | null;

  @ManyToOne(() => Project, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'project_id' })
  project: Project;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}
