import { MigrationInterface, QueryRunner } from 'typeorm';

export class DesignPresentationLinks1790901100000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`
      CREATE TABLE project_design_presentation_links (
        id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        presentation_id uuid NOT NULL REFERENCES project_design_presentations ON DELETE CASCADE,
        token_hash char(64) NOT NULL UNIQUE,
        password_hash varchar(100) NOT NULL,
        expires_at timestamptz NOT NULL,
        allow_pdf boolean NOT NULL DEFAULT false,
        revoked_at timestamptz,
        failed_attempts int NOT NULL DEFAULT 0,
        locked_until timestamptz,
        view_count int NOT NULL DEFAULT 0,
        last_viewed_at timestamptz,
        created_by uuid REFERENCES users ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX ON project_design_presentation_links(presentation_id);
    `);
  }

  async down(runner: QueryRunner) {
    await runner.query(`DROP TABLE project_design_presentation_links;`);
  }
}
