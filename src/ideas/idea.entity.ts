import { Column, CreateDateColumn, Entity, PrimaryColumn, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

export interface Points { for: string[]; against: string[]; open: string[] }
export interface Finding { id: string; text: string; source_label: string | null; source_url: string | null; agent?: string | null }

/** An idea of a project. Its drawing and questions live on its own discussion page. */
@Entity('project_ideas')
export class ProjectIdea {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ name: 'project_id', type: 'uuid' }) projectId: string;
  @Column({ name: 'discussion_id', type: 'uuid', unique: true }) discussionId: string;
  @Column('text') title: string;
  @Column({ type: 'text', default: '' }) summary: string;
  @Column({ type: 'jsonb', default: () => `'{"for":[],"against":[],"open":[]}'` }) points: Points;
  @Column({ type: 'jsonb', default: () => "'[]'" }) findings: Finding[];
  @Column({ type: 'text', default: 'open' }) state: 'open' | 'combined' | 'deleted' | 'goal';
  @Column({ name: 'delete_reason', type: 'text', nullable: true }) deleteReason: string | null;
  @Column({ name: 'goal_id', type: 'uuid', nullable: true }) goalId: string | null;
  @Column({ name: 'combined_into_id', type: 'uuid', nullable: true }) combinedIntoId: string | null;
  @Column({ type: 'int', default: 1 }) revision: number;
  @Column({ name: 'working_agent', type: 'text', nullable: true }) workingAgent: string | null;
  @Column({ name: 'working_at', type: 'timestamptz', nullable: true }) workingAt: Date | null;
  @Column({ name: 'created_by_id', type: 'uuid', nullable: true }) createdById: string | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt: Date;
}

@Entity('project_idea_turns')
export class ProjectIdeaTurn {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ name: 'idea_id', type: 'uuid' }) ideaId: string;
  @Column({ name: 'author_kind', type: 'text' }) authorKind: 'person' | 'ai';
  @Column({ name: 'author_name', type: 'text' }) authorName: string;
  @Column({ type: 'text', nullable: true }) role: 'builds' | 'doubts' | null;
  @Column('text') text: string;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz', default: () => 'clock_timestamp()' }) createdAt: Date;
}

@Entity('project_idea_links')
export class ProjectIdeaLink {
  @PrimaryColumn({ name: 'idea_id', type: 'uuid' }) ideaId: string;
  @PrimaryColumn('text') kind: 'discussion' | 'wireframe' | 'design';
  @PrimaryColumn({ name: 'ref_id', type: 'text' }) refId: string;
}
