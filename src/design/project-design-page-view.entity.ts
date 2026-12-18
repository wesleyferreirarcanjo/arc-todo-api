import { Column, Entity, JoinColumn, ManyToOne, PrimaryColumn } from 'typeorm';
import { User } from '../users/user.entity';
import { ProjectDesignPage } from './project-design-page.entity';

/** The newest page version each person has looked at (BR-DESIGN-18). */
@Entity('project_design_page_views')
export class ProjectDesignPageView {
  @PrimaryColumn({ name: 'page_id', type: 'uuid' })
  pageId: string;

  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId: string;

  @Column({ name: 'seen_version', type: 'int' })
  seenVersion: number;

  @Column({ name: 'seen_at', type: 'timestamptz' })
  seenAt: Date;

  @ManyToOne(() => ProjectDesignPage, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'page_id' })
  page: ProjectDesignPage;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user: User;
}
