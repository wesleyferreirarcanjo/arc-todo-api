import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Which flows of a Product map a workflow covers, and flows no screen can show. Additive only.
 * A flow is a feature, or one case of it; an empty case_id is a feature without cases.
 */
export class WorkflowFlows1790902161000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`CREATE TABLE workflow_flows (
      project_id uuid NOT NULL,
      map_id text NOT NULL,
      feature_id text NOT NULL,
      case_id text NOT NULL DEFAULT '',
      workflow_id uuid NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
      PRIMARY KEY (project_id, map_id, feature_id, case_id, workflow_id),
      FOREIGN KEY (project_id, map_id) REFERENCES project_products(project_id, map_id) ON DELETE CASCADE)`);
    await runner.query('CREATE INDEX workflow_flows_workflow ON workflow_flows (workflow_id)');
    await runner.query(`CREATE TABLE workflow_flow_skips (
      project_id uuid NOT NULL,
      map_id text NOT NULL,
      feature_id text NOT NULL,
      case_id text NOT NULL DEFAULT '',
      reason text NOT NULL,
      PRIMARY KEY (project_id, map_id, feature_id, case_id),
      FOREIGN KEY (project_id, map_id) REFERENCES project_products(project_id, map_id) ON DELETE CASCADE)`);
  }

  async down(runner: QueryRunner) {
    await runner.query('DROP TABLE workflow_flow_skips');
    await runner.query('DROP TABLE workflow_flows');
  }
}
