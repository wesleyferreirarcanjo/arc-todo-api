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
import type { BuiltSlide, PresentationSlide } from './design-presentation.util';
import { ProjectDesign } from './project-design.entity';

/** A frozen deck of boards for people outside Arc Todo (#arc-1067). Outsiders see only `built_slides`. */
@Entity('project_design_presentations')
export class ProjectDesignPresentation {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'design_id', type: 'uuid' })
  designId: string;

  @Column({ type: 'varchar', length: 120 })
  title: string;

  @Column({ type: 'jsonb', default: () => "'[]'" })
  slides: PresentationSlide[];

  @Column({ name: 'built_at', type: 'timestamptz', nullable: true })
  builtAt: Date | null;

  @Column({ name: 'built_slides', type: 'jsonb', nullable: true })
  builtSlides: BuiltSlide[] | null;

  /** Object-store bucket of the built files. Null means the MinIO bucket. */
  @Column({ type: 'text', nullable: true })
  bucket: string | null;

  /** Total size of the built files, counted toward the R2 cap. */
  @Column({ name: 'size_bytes', type: 'bigint', default: 0 })
  sizeBytes: string;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy: string | null;

  @ManyToOne(() => ProjectDesign, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'design_id' })
  design: ProjectDesign;

  @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'created_by' })
  createdByUser: User | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
