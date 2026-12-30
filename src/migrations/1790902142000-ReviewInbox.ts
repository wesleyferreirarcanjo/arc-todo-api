import { MigrationInterface, QueryRunner } from 'typeorm';

export class ReviewInbox1790902142000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`CREATE TABLE review_priorities (
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      task_id uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      revision uuid NOT NULL, token uuid NOT NULL,
      position integer CHECK (position >= 0),
      state text NOT NULL CHECK (state IN ('ready','skipped','deferred')),
      PRIMARY KEY (user_id, project_id, task_id, revision))`);
  }

  async down(runner: QueryRunner) {
    await runner.query('DROP TABLE review_priorities');
  }
}
