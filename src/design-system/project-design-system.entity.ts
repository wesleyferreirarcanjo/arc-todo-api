import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  OneToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Project } from '../projects/project.entity';

@Entity('project_design_systems')
export class ProjectDesignSystem {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'project_id', unique: true })
  projectId: string;

  @Column({ type: 'text' })
  title: string;

  @Column({ type: 'int', array: true, default: () => `'{375,768,1280,1440}'` })
  breakpoints: number[];

  @Column({ name: 'tokens_css', type: 'text', default: '' })
  tokensCss: string;

  @Column({ name: 'base_css', type: 'text', default: '' })
  baseCss: string;

  @OneToOne(() => Project, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'project_id' })
  project: Project;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}
