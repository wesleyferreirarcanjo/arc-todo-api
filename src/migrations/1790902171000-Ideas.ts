import { MigrationInterface, QueryRunner } from 'typeorm';

/** Ideas, their talk and their links. Additive only. */
export class Ideas1790902171000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    // discussion_id has no ON DELETE: checked at the end of the statement, so deleting a project removes both.
    await runner.query(`CREATE TABLE project_ideas (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      discussion_id uuid NOT NULL UNIQUE REFERENCES project_discussions(id),
      title text NOT NULL,
      summary text NOT NULL DEFAULT '',
      points jsonb NOT NULL DEFAULT '{"for":[],"against":[],"open":[]}',
      findings jsonb NOT NULL DEFAULT '[]',
      state text NOT NULL DEFAULT 'open' CHECK (state IN ('open','combined','deleted','goal')),
      delete_reason text,
      goal_id uuid REFERENCES tasks(id) ON DELETE SET NULL,
      combined_into_id uuid REFERENCES project_ideas(id) ON DELETE SET NULL,
      revision int NOT NULL DEFAULT 1,
      working_agent text,
      working_at timestamptz,
      created_by_id uuid REFERENCES users(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now())`);
    await runner.query('CREATE INDEX project_ideas_project ON project_ideas (project_id, state, updated_at DESC)');
    // clock_timestamp: turns are ordered by when they were written under the idea's lock, not by transaction start.
    await runner.query(`CREATE TABLE project_idea_turns (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      idea_id uuid NOT NULL REFERENCES project_ideas(id) ON DELETE CASCADE,
      author_kind text NOT NULL CHECK (author_kind IN ('person','ai')),
      author_name text NOT NULL,
      role text CHECK (role IN ('builds','doubts')),
      text text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp())`);
    await runner.query('CREATE INDEX project_idea_turns_idea ON project_idea_turns (idea_id, created_at)');
    await runner.query(`CREATE TABLE project_idea_links (
      idea_id uuid NOT NULL REFERENCES project_ideas(id) ON DELETE CASCADE,
      kind text NOT NULL CHECK (kind IN ('discussion','wireframe','design')),
      ref_id text NOT NULL,
      PRIMARY KEY (idea_id, kind, ref_id))`);
  }

  async down(runner: QueryRunner) {
    await runner.query('DROP TABLE project_idea_links');
    await runner.query('DROP TABLE project_idea_turns');
    await runner.query('DROP TABLE project_ideas');
  }
}
