import { MigrationInterface, QueryRunner } from 'typeorm';

/** A discussion that goes on over several pages: every later page names the first one. Additive only. */
export class DiscussionPages1790902157000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(
      'ALTER TABLE project_discussions ADD COLUMN thread_id uuid REFERENCES project_discussions(id) ON DELETE SET NULL',
    );
    await runner.query('CREATE INDEX project_discussions_thread ON project_discussions (thread_id)');
  }

  async down(runner: QueryRunner) {
    await runner.query('ALTER TABLE project_discussions DROP COLUMN thread_id');
  }
}
