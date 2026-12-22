import { MigrationInterface, QueryRunner } from 'typeorm';

export class DesignR21790902121000 implements MigrationInterface {
  async up(q: QueryRunner) {
    // Existing null destinations remain readable from the original MinIO bucket.
    await q.query('ALTER TABLE project_design_assets ADD COLUMN IF NOT EXISTS bucket text');
    await q.query('ALTER TABLE project_design_presentations ADD COLUMN IF NOT EXISTS bucket text');
    await q.query('ALTER TABLE project_design_presentations ADD COLUMN IF NOT EXISTS size_bytes bigint NOT NULL DEFAULT 0');
  }

  async down() {
    // Preserve object locations across rollbacks.
  }
}
