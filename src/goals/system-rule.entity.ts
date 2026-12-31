import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';

/** A standing rule of a project, or of one of its systems. */
@Entity('system_rules')
export class SystemRule {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ name: 'project_id', type: 'uuid' }) projectId: string;
  @Column({ name: 'system_id', type: 'uuid', nullable: true }) systemId: string | null;
  @Column('text') text: string;
  @Column({ name: 'need_id', type: 'uuid', nullable: true }) needId: string | null;
  @Column({ default: true }) active: boolean;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt: Date;
}
