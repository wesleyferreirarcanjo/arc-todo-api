import { Column, Entity, PrimaryColumn } from 'typeorm';

/** Up to when a person has seen News. */
@Entity('news_visits')
export class NewsVisit {
  @PrimaryColumn({ name: 'user_id', type: 'uuid' }) userId: string;
  @Column({ name: 'seen_at', type: 'timestamptz', precision: 3 }) seenAt: Date;
}
