import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

export type NewsKind = 'change' | 'notice';

/** One line of News: a finished goal (`change`) or a text a person wrote (`notice`). */
@Entity('news_entries')
export class NewsEntry {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ name: 'project_id', type: 'uuid' }) projectId: string;
  @Column('text') kind: NewsKind;
  /** The goal of a change, one entry each. */
  @Column({ name: 'task_id', type: 'uuid', nullable: true, unique: true }) taskId: string | null;
  @Column('text') title: string;
  @Column({ type: 'text', default: '' }) body: string;
  @Column({ type: 'boolean', default: false }) important: boolean;
  @Column({ name: 'author_id', type: 'uuid', nullable: true }) authorId: string | null;
  @Column({ name: 'published_at', type: 'timestamptz', precision: 3, default: () => 'now()' }) publishedAt: Date;
  @Column({ name: 'edited_at', type: 'timestamptz', nullable: true }) editedAt: Date | null;
  @Column({ name: 'taken_down_at', type: 'timestamptz', nullable: true }) takenDownAt: Date | null;
}
