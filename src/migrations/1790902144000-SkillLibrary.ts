import { MigrationInterface, QueryRunner } from 'typeorm';

export class SkillLibrary1790902144000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`
      CREATE TABLE skill_snapshot_states (
        owner_id uuid REFERENCES users(id) ON DELETE CASCADE,
        source_id text NOT NULL,
        revision text NOT NULL,
        captured_at timestamptz NOT NULL,
        last_successful_at timestamptz,
        unavailable_sources text[] NOT NULL,
        PRIMARY KEY (owner_id, source_id)
      );
      CREATE TABLE skill_entries (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        owner_id uuid REFERENCES users(id) ON DELETE CASCADE,
        project_id uuid REFERENCES projects(id) ON DELETE CASCADE,
        original_id uuid REFERENCES skill_entries(id) ON DELETE CASCADE,
        publisher_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        source_id text,
        partition_key text,
        source_key text,
        kind text NOT NULL CHECK (kind IN ('skill','server','tool')),
        metadata jsonb NOT NULL,
        links jsonb NOT NULL,
        retired boolean NOT NULL DEFAULT false,
        CHECK ((owner_id IS NOT NULL AND owner_id = publisher_id AND project_id IS NULL
          AND original_id IS NULL AND source_id IS NOT NULL AND partition_key IS NOT NULL AND source_key IS NOT NULL)
          OR (project_id IS NOT NULL AND original_id IS NOT NULL AND owner_id IS NULL
          AND source_id IS NULL AND partition_key IS NULL AND source_key IS NULL)),
        UNIQUE (owner_id, source_id, partition_key, kind, source_key),
        UNIQUE (project_id, original_id)
      );
      CREATE TABLE skill_comments (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        entry_id uuid NOT NULL REFERENCES skill_entries(id) ON DELETE CASCADE,
        author_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        body text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 8000),
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX skill_comments_order ON skill_comments (entry_id, created_at, id);
    `);
  }

  async down(runner: QueryRunner) {
    await runner.query('DROP TABLE skill_comments, skill_entries, skill_snapshot_states');
  }
}
