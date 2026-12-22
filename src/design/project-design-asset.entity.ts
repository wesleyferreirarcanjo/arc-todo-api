import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { User } from '../users/user.entity';
import { DesignFontFace } from './design-paint.util';
import { ProjectDesign } from './project-design.entity';

@Entity('project_design_assets')
export class ProjectDesignAsset {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'design_id', type: 'uuid' })
  designId: string;

  @Column({ name: 'object_key', type: 'text' })
  objectKey: string;

  /** Object-store bucket. Null means the MinIO bucket. */
  @Column({ type: 'text', nullable: true })
  bucket: string | null;

  @Column({ type: 'text' })
  mime: string;

  @Column({ name: 'size_bytes', type: 'int' })
  sizeBytes: number;

  @Column({ type: 'int', nullable: true })
  width: number | null;

  @Column({ type: 'int', nullable: true })
  height: number | null;

  /** Set on font files only; null for pictures. */
  @Column({ type: 'jsonb', nullable: true })
  font: DesignFontFace | null;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy: string | null;

  @ManyToOne(() => ProjectDesign, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'design_id' })
  design: ProjectDesign;

  @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'created_by' })
  createdByUser: User | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;
}
