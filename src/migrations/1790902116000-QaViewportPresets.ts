import { MigrationInterface, QueryRunner } from 'typeorm';

export class QaViewportPresets1790902116000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`CREATE TABLE qa_viewport_presets (
      project_id uuid PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
      widths integer[] NOT NULL, discover boolean NOT NULL)`);
  }

  async down(q: QueryRunner) {
    await q.query('DROP TABLE qa_viewport_presets');
  }
}
