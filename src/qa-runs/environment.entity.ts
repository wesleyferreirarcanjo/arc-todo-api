import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

export const operations = [
  'navigate',
  'redirect',
  'setup',
  'password',
  'submit',
  'create',
  'update',
  'delete',
] as const;
export type Operation = (typeof operations)[number];

@Entity('qa_environments')
export class QaEnvironment {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ name: 'project_id', type: 'uuid' }) projectId: string;
  @Column({ type: 'text', default: 'production' }) kind: string;
  @Column({ type: 'text', array: true }) origins: string[];
  @Column({ name: 'deployed_build', type: 'text' }) deployedBuild: string;
  @Column({ name: 'credential_refs', type: 'jsonb', default: {} })
  credentialRefs: Record<string, string>;
  @Column({ type: 'jsonb', default: [] }) grants: {
    accountId: string;
    workflowId: string;
    origin: string;
    operations: Operation[];
    reviewedPages?: { path: string; mask: string[] }[];
    /** Test sites with made-up data only: runs film themselves, type sample text and create records. */
    film?: boolean;
    preview?: { userId: string; revisionId: string; stateId: string; href: string };
  }[];
}
