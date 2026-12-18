import { MigrationInterface, QueryRunner } from 'typeorm';

export class DesignReviewerFields1790901000000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`
      ALTER TABLE project_design_pages
        ADD COLUMN updated_by_agent text,
        ADD COLUMN updated_task_ref text,
        ADD COLUMN review_status text NOT NULL DEFAULT 'none'
          CHECK (review_status IN ('none','approved','changes_requested')),
        ADD COLUMN review_note text,
        ADD COLUMN reviewed_version integer,
        ADD COLUMN reviewed_by uuid REFERENCES users ON DELETE SET NULL,
        ADD COLUMN reviewed_at timestamptz;
      ALTER TABLE project_design_versions
        ADD COLUMN agent_name text,
        ADD COLUMN task_ref text;
      CREATE TABLE project_design_page_views (
        page_id uuid NOT NULL REFERENCES project_design_pages ON DELETE CASCADE,
        user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
        seen_version integer NOT NULL,
        seen_at timestamptz NOT NULL,
        PRIMARY KEY (page_id, user_id)
      );
    `);
  }

  async down(runner: QueryRunner) {
    await runner.query(`
      DROP TABLE project_design_page_views;
      ALTER TABLE project_design_versions DROP COLUMN agent_name, DROP COLUMN task_ref;
      ALTER TABLE project_design_pages
        DROP COLUMN updated_by_agent, DROP COLUMN updated_task_ref, DROP COLUMN review_status,
        DROP COLUMN review_note, DROP COLUMN reviewed_version, DROP COLUMN reviewed_by,
        DROP COLUMN reviewed_at;
    `);
  }
}
