import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { User } from '../users/user.entity';
import { ProjectDesignPresentation } from './design-presentation.entity';

/** A password-protected, expiring outside link to a built presentation (#arc-1069). Token and password are stored only as hashes. */
@Entity('project_design_presentation_links')
export class ProjectDesignPresentationLink {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'presentation_id', type: 'uuid' })
  presentationId: string;

  /** SHA-256 hex of the link token. */
  @Column({ name: 'token_hash', type: 'char', length: 64, unique: true })
  tokenHash: string;

  /** bcrypt hash of the normalized password. */
  @Column({ name: 'password_hash', type: 'varchar', length: 100 })
  passwordHash: string;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt: Date;

  @Column({ name: 'allow_pdf', type: 'boolean', default: false })
  allowPdf: boolean;

  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true })
  revokedAt: Date | null;

  @Column({ name: 'failed_attempts', type: 'int', default: 0 })
  failedAttempts: number;

  @Column({ name: 'locked_until', type: 'timestamptz', nullable: true })
  lockedUntil: Date | null;

  @Column({ name: 'view_count', type: 'int', default: 0 })
  viewCount: number;

  @Column({ name: 'last_viewed_at', type: 'timestamptz', nullable: true })
  lastViewedAt: Date | null;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy: string | null;

  @ManyToOne(() => ProjectDesignPresentation, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'presentation_id' })
  presentation: ProjectDesignPresentation;

  @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'created_by' })
  createdByUser: User | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
