import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryColumn } from 'typeorm';
import { ProjectDesignPage } from '../design/project-design-page.entity';
import { Task } from '../tasks/task.entity';

export const LINK_KINDS = ['workflow', 'wireframe', 'diagram', 'video', 'document', 'discussion', 'design'] as const;
export type LinkKind = (typeof LINK_KINDS)[number];

/** Something made for a goal. `design` pages are kept in `DesignPageTask` instead. */
@Entity('goal_links')
@Index('goal_links_target', ['kind', 'refId'])
export class GoalLinkRow {
  @PrimaryColumn({ name: 'task_id', type: 'uuid' }) taskId: string;
  @PrimaryColumn({ type: 'text' }) kind: Exclude<LinkKind, 'design'>;
  @PrimaryColumn({ name: 'ref_id', type: 'text' }) refId: string;
  /** Empty shows the target's own title. */
  @Column({ type: 'text', default: '' }) label: string;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt: Date;

  @ManyToOne(() => Task, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'task_id' })
  task?: Task;
}

/** Design pages keep their own table; it is read together with goal_links. */
@Entity('project_design_page_tasks')
export class DesignPageTask {
  @PrimaryColumn({ name: 'page_id', type: 'uuid' }) pageId: string;
  @PrimaryColumn({ name: 'task_id', type: 'uuid' }) taskId: string;

  @ManyToOne(() => ProjectDesignPage, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'page_id' })
  page?: ProjectDesignPage;

  @ManyToOne(() => Task, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'task_id' })
  task?: Task;
}
