import { MigrationInterface, QueryRunner } from 'typeorm';

export class WorkflowRevisions1790901200000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`
 CREATE TABLE workflows (
 id uuid PRIMARY KEY,
 project_id uuid NOT NULL REFERENCES projects ON DELETE CASCADE,
 latest_revision int NOT NULL DEFAULT 0,
 published_revision int,
 UNIQUE(project_id,id)
 );
 CREATE TABLE workflow_revisions (
 id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
 project_id uuid NOT NULL,
 workflow_id uuid NOT NULL,
 revision int NOT NULL,
 author_id uuid REFERENCES users ON DELETE SET NULL,
 draft jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(project_id,workflow_id,revision),
 FOREIGN KEY(project_id,workflow_id) REFERENCES workflows(project_id,id) ON DELETE CASCADE
 );
 CREATE TABLE workflow_screens (
 project_id uuid NOT NULL REFERENCES projects ON DELETE CASCADE,
 id text NOT NULL,
 version int NOT NULL,
 author_id uuid REFERENCES users ON DELETE SET NULL,
 description text NOT NULL,
 masked_image_ref text,
 PRIMARY KEY(project_id,id,version)
 );
 `);
  }
  async down(runner: QueryRunner) {
    await runner.query(
      'DROP TABLE workflow_screens, workflow_revisions, workflows',
    );
  }
}
