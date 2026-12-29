import { MigrationInterface, QueryRunner } from 'typeorm';

export class DesignReview1790902133000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`CREATE TABLE design_reviews (
      task_id uuid PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
      project_id uuid NOT NULL, identity text NOT NULL, UNIQUE(project_id,identity),
      revision integer NOT NULL DEFAULT 1, occurrences jsonb NOT NULL,
      history jsonb NOT NULL DEFAULT '[]'
    );
    CREATE INDEX design_review_findings ON design_reviews USING gin(occurrences jsonb_path_ops)`);
  }
  async down(runner: QueryRunner) {
    await runner.query(`UPDATE tasks SET metadata=metadata-'reviewOnly' WHERE id IN (SELECT task_id FROM design_reviews);
      DROP TABLE design_reviews`);
  }
}
