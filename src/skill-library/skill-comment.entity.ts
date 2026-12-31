import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

@Entity('skill_comments')
@Index(['entryId', 'createdAt', 'id'])
export class SkillComment {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ name: 'entry_id', type: 'uuid' }) entryId: string;
  @Column({ name: 'author_id', type: 'uuid' }) authorId: string;
  @Column('text') body: string;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt: Date;
}
