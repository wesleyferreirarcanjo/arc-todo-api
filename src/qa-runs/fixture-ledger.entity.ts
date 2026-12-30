import { Column, Entity, PrimaryColumn, Unique } from 'typeorm';

export type CleanupReceipt = { runId: string; keys: string[] };

@Entity('qa_fixture_ledger')
@Unique(['runId', 'branchId', 'position'])
export class FixtureLedger {
  @PrimaryColumn('uuid') key: string;
  @Column('uuid', { name: 'run_id' }) runId: string;
  @Column('uuid', { name: 'branch_id' }) branchId: string;
  @Column() position: number;
  @Column() digest: string;
  @Column('text', { nullable: true }) handle: string | null;
  @Column() status: 'reserved' | 'owned' | 'removed' | 'retained' | 'review';
}
