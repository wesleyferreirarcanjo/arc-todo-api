import { Check, Column, Entity, PrimaryColumn, PrimaryGeneratedColumn, Unique } from 'typeorm';
import type { EntryDto, Kind } from './snapshot.dto';

export type Metadata = Omit<EntryDto, 'sourceKey' | 'kind' | 'links' | 'agentModes'> & {
  agentModes?: EntryDto['agentModes'];
};

@Entity('skill_entries')
@Check(`(owner_id IS NOT NULL AND owner_id = publisher_id AND project_id IS NULL
  AND original_id IS NULL AND source_id IS NOT NULL AND partition_key IS NOT NULL AND source_key IS NOT NULL)
  OR (project_id IS NOT NULL AND original_id IS NOT NULL AND owner_id IS NULL
  AND source_id IS NULL AND partition_key IS NULL AND source_key IS NULL)`)
@Unique(['ownerId', 'sourceId', 'partitionKey', 'kind', 'sourceKey'])
@Unique(['projectId', 'originalId'])
export class SkillEntry {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ name: 'owner_id', type: 'uuid', nullable: true }) ownerId: string | null;
  @Column({ name: 'project_id', type: 'uuid', nullable: true }) projectId: string | null;
  @Column({ name: 'original_id', type: 'uuid', nullable: true }) originalId: string | null;
  @Column({ name: 'publisher_id', type: 'uuid' }) publisherId: string;
  @Column({ name: 'source_id', type: 'text', nullable: true }) sourceId: string | null;
  @Column({ name: 'partition_key', type: 'text', nullable: true }) partitionKey: string | null;
  @Column({ name: 'source_key', type: 'text', nullable: true }) sourceKey: string | null;
  @Column('text') kind: Kind;
  @Column('jsonb') metadata: Metadata;
  @Column('jsonb') links: EntryDto['links'] | { id: string }[];
  @Column({ default: false }) retired: boolean;
}

@Entity('skill_snapshot_states')
export class SkillSnapshotState {
  @PrimaryColumn('uuid', { name: 'owner_id' }) ownerId: string;
  @PrimaryColumn('text', { name: 'source_id' }) sourceId: string;
  @Column('text') revision: string;
  @Column('timestamptz', { name: 'captured_at' }) capturedAt: Date;
  @Column('timestamptz', { name: 'last_successful_at', nullable: true }) lastSuccessfulAt: Date | null;
  @Column('text', { name: 'unavailable_sources', array: true }) unavailableSources: string[];
}
