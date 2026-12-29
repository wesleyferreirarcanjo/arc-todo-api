import { MigrationInterface, QueryRunner } from 'typeorm';

export class Tutorials1790902131000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`
      CREATE TABLE tutorials (
        id uuid PRIMARY KEY, owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        product text NOT NULL, locale text NOT NULL, lesson text NOT NULL,
        UNIQUE(owner_id,project_id,product,locale,lesson)
      );
      CREATE TABLE tutorial_revisions (
        tutorial_id uuid REFERENCES tutorials ON DELETE CASCADE, revision int, ref text NOT NULL,
        title text NOT NULL, waiting int NOT NULL, created_at timestamptz DEFAULT now(),
        PRIMARY KEY(tutorial_id,revision)
      );
      CREATE TABLE tutorial_renders (
        job_id uuid PRIMARY KEY REFERENCES generation_jobs ON DELETE CASCADE,
        tutorial_id uuid NOT NULL, revision int NOT NULL, format text NOT NULL,
        result text, manifest jsonb, FOREIGN KEY(tutorial_id,revision) REFERENCES tutorial_revisions ON DELETE CASCADE,
        UNIQUE(tutorial_id,revision,format)
      );
      CREATE TABLE tutorial_narration (
        asset_id uuid PRIMARY KEY REFERENCES generation_resources ON DELETE CASCADE, speech_key text NOT NULL
      );
      CREATE TABLE tutorial_renderers (
        owner_id uuid REFERENCES users ON DELETE CASCADE, project_id uuid REFERENCES projects ON DELETE CASCADE,
        format text, expires timestamptz NOT NULL, PRIMARY KEY(owner_id,project_id,format)
      );
    `);
  }
  async down(runner: QueryRunner) {
    await runner.query('DROP TABLE tutorial_narration, tutorial_renderers, tutorial_renders, tutorial_revisions, tutorials');
  }
}
