import { MigrationInterface, QueryRunner } from 'typeorm';

export class WorkflowR21790902117000 implements MigrationInterface {
  async up(q: QueryRunner) {
    // Existing null destinations remain readable from the original MinIO bucket.
    await q.query('ALTER TABLE qa_evidence_blobs ADD COLUMN IF NOT EXISTS bucket text');
  }

  async down() {
    // Preserve object locations across rollbacks.
  }
}
