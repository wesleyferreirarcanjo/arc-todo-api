import { MigrationInterface, QueryRunner } from 'typeorm';

export class WorkflowImpact1790902108000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`
      CREATE INDEX workflow_dependency_refs ON workflow_revisions USING gin ((draft->'steps') jsonb_path_ops);
      CREATE TABLE workflow_impacts (
        seq serial PRIMARY KEY, id uuid DEFAULT uuid_generate_v4() UNIQUE NOT NULL,
        project_id uuid NOT NULL REFERENCES projects ON DELETE CASCADE,
        request_id text NOT NULL, environment_ref text NOT NULL, repository text NOT NULL,
        restored_from int, delivery jsonb NOT NULL, snapshot jsonb NOT NULL, affected jsonb NOT NULL,
        created_at timestamptz DEFAULT clock_timestamp() NOT NULL, UNIQUE(project_id,request_id)
      );
      CREATE INDEX workflow_impact_scope ON workflow_impacts(project_id,environment_ref,repository,seq);
      CREATE TABLE workflow_impact_reviews (
        id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        revision_id uuid NOT NULL REFERENCES workflow_revisions ON DELETE CASCADE,
        environment_ref text NOT NULL, build_ref text NOT NULL, run_id uuid NOT NULL REFERENCES qa_runs ON DELETE CASCADE,
        through int NOT NULL REFERENCES workflow_impacts ON DELETE CASCADE,
        UNIQUE(revision_id,environment_ref,build_ref)
      );
    `);
  }
  async down(runner: QueryRunner) {
    await runner.query(
      'DROP TABLE workflow_impact_reviews, workflow_impacts; DROP INDEX workflow_dependency_refs',
    );
  }
}
