import { Column, Entity, Index, PrimaryGeneratedColumn, Unique } from 'typeorm';

@Entity('skill_refresh_jobs')
@Unique(['ownerId', 'requestId'])
@Index('active_skill_refresh', ['ownerId', 'deviceId'], { unique: true, where: "status IN ('queued','running')" })
export class RefreshJob {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column('uuid', { name: 'owner_id' }) ownerId: string;
  @Column('uuid', { name: 'device_id' }) deviceId: string;
  @Column('text', { name: 'source_id' }) sourceId: string;
  @Column('uuid', { name: 'request_id' }) requestId: string;
  @Column('text', { name: 'ticket_hash', unique: true, select: false }) ticketHash: string;
  @Column('text', { name: 'command_id', nullable: true }) commandId: string | null;
  @Column('text') status: 'queued' | 'running' | 'succeeded' | 'partial' | 'failed';
  @Column('timestamptz', { name: 'expires_at' }) expiresAt: Date;
  @Column('timestamptz', { name: 'last_successful_at', nullable: true }) lastSuccessfulAt: Date | null;
  @Column('text', { name: 'unavailable_sources', array: true, default: '{}' }) unavailableSources: string[];
  @Column('text', { name: 'error_code', nullable: true }) errorCode: string | null;
}
