import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * News entries and the last visit of each person. Additive only.
 * Times keep milliseconds, as the browser does: a finer one would leave an entry new forever.
 */
export class News1790902160000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`CREATE TABLE news_entries (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      kind text NOT NULL CHECK (kind IN ('change','notice')),
      task_id uuid UNIQUE REFERENCES tasks(id) ON DELETE CASCADE,
      title text NOT NULL,
      body text NOT NULL DEFAULT '',
      important boolean NOT NULL DEFAULT false,
      author_id uuid REFERENCES users(id) ON DELETE SET NULL,
      published_at timestamptz(3) NOT NULL DEFAULT now(),
      edited_at timestamptz,
      taken_down_at timestamptz,
      CHECK ((kind = 'change') = (task_id IS NOT NULL)),
      CHECK (kind = 'notice' OR NOT important))`);
    await runner.query('CREATE INDEX news_entries_project ON news_entries (project_id, published_at DESC)');
    await runner.query(`CREATE TABLE news_visits (
      user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      seen_at timestamptz(3) NOT NULL)`);
  }

  async down(runner: QueryRunner) {
    await runner.query('DROP TABLE news_visits');
    await runner.query('DROP TABLE news_entries');
  }
}
