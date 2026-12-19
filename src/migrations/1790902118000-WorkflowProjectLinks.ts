import { Logger } from '@nestjs/common';
import { MigrationInterface, QueryRunner } from 'typeorm';

/** Drop the constraint of `type` on `table` that covers exactly `columns`. */
async function dropConstraint(
  q: QueryRunner,
  table: string,
  type: 'f' | 'u',
  columns: string[],
) {
  const rows: { name: string }[] = await q.query(
    `SELECT c.conname AS name FROM pg_constraint c
     WHERE c.conrelid=$1::regclass AND c.contype=$2
     AND (SELECT array_agg(a.attname::text ORDER BY a.attname) FROM pg_attribute a
          WHERE a.attrelid=c.conrelid AND a.attnum=ANY(c.conkey))=$3::text[]`,
    [table, type, [...columns].sort()],
  );
  if (rows.length !== 1)
    throw new Error(`Expected one ${type} constraint on ${table}(${columns})`);
  await q.query(`ALTER TABLE ${table} DROP CONSTRAINT "${rows[0].name}"`);
}

const counts = async (q: QueryRunner) =>
  (
    await q.query(`SELECT
      (SELECT count(*) FROM workflows)::int AS workflows,
      (SELECT count(*) FROM workflow_revisions)::int AS revisions,
      (SELECT count(*) FROM workflow_screens)::int AS screens`)
  )[0] as { workflows: number; revisions: number; screens: number };

// Empty shells: no revision (so no steps or published content), no run and no grant naming them.
export const EMPTY_SHELLS = `SELECT w.id FROM workflows w
  WHERE w.latest_revision=0 AND w.published_revision IS NULL
  AND NOT EXISTS (SELECT FROM workflow_revisions r WHERE r.workflow_id=w.id)
  AND NOT EXISTS (SELECT FROM qa_runs q WHERE q.state->'revision'->>'workflowId'=w.id::text
    OR q.state::text LIKE '%' || w.id::text || '%')
  AND NOT EXISTS (SELECT FROM qa_environments e WHERE e.grants::text LIKE '%' || w.id::text || '%')
  ORDER BY w.id`;

export class WorkflowProjectLinks1790902118000 implements MigrationInterface {
  async up(q: QueryRunner) {
    const before = await counts(q);
    const foreign: { name: string; source: string }[] = await q.query(
      `SELECT conname AS name, conrelid::regclass::text AS source FROM pg_constraint
       WHERE confrelid='workflows'::regclass AND contype='f'`,
    );
    if (foreign.some((fk) => fk.source !== 'workflow_revisions'))
      throw new Error('Unexpected foreign keys on workflows: ' + JSON.stringify(foreign));
    await q.query(`
      CREATE TABLE workflow_projects (
        workflow_id uuid NOT NULL REFERENCES workflows ON DELETE CASCADE,
        project_id uuid NOT NULL REFERENCES projects ON DELETE CASCADE,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (workflow_id, project_id)
      );
      CREATE INDEX workflow_projects_project ON workflow_projects (project_id, workflow_id);
      INSERT INTO workflow_projects (workflow_id, project_id) SELECT id, project_id FROM workflows;
    `);
    await dropConstraint(q, 'workflow_revisions', 'f', ['project_id', 'workflow_id']);
    await dropConstraint(q, 'workflow_revisions', 'u', ['project_id', 'workflow_id', 'revision']);
    await q.query(`
      ALTER TABLE workflow_revisions
        ADD CONSTRAINT workflow_revisions_workflow_fkey FOREIGN KEY (workflow_id) REFERENCES workflows ON DELETE CASCADE,
        ADD CONSTRAINT workflow_revisions_workflow_revision_key UNIQUE (workflow_id, revision),
        DROP COLUMN project_id;
    `);
    await dropConstraint(q, 'workflows', 'u', ['project_id', 'id']);
    await dropConstraint(q, 'workflows', 'f', ['project_id']);
    await q.query('ALTER TABLE workflows DROP COLUMN project_id');
    // Screen versions outlive the project that first saved them.
    await dropConstraint(q, 'workflow_screens', 'f', ['project_id']);
    await q.query('ALTER TABLE workflow_screens RENAME COLUMN project_id TO scope_id');

    const shells: { id: string }[] = await q.query(EMPTY_SHELLS);
    Logger.log(
      `Workflow links: ${before.workflows} workflows, ${before.revisions} revisions, ` +
        `${before.screens} screens; removing ${shells.length} empty shells ${JSON.stringify(shells.map((s) => s.id))}`,
      'WorkflowProjectLinks',
    );
    if (shells.length)
      await q.query('DELETE FROM workflows WHERE id=ANY($1::uuid[])', [shells.map((s) => s.id)]);
    const after = await counts(q);
    const [{ links }] = await q.query('SELECT count(*)::int AS links FROM workflow_projects');
    if (
      after.workflows !== before.workflows - shells.length ||
      after.revisions !== before.revisions ||
      after.screens !== before.screens ||
      links !== after.workflows
    )
      throw new Error('Workflow link backfill changed counts: ' + JSON.stringify({ before, after, links }));
  }

  async down(q: QueryRunner) {
    const [{ lossy }] = await q.query(`SELECT count(*)::int AS lossy FROM workflows w
      WHERE (SELECT count(*) FROM workflow_projects p WHERE p.workflow_id=w.id)<>1`);
    const [{ orphans }] = await q.query(`SELECT count(*)::int AS orphans FROM workflow_screens s
      WHERE NOT EXISTS (SELECT FROM projects p WHERE p.id=s.scope_id)`);
    if (lossy || orphans)
      throw new Error(
        `${lossy} standalone or shared workflows and ${orphans} screen versions without a project; refusing a lossy downgrade`,
      );
    await q.query(`
      ALTER TABLE workflow_screens RENAME COLUMN scope_id TO project_id;
      ALTER TABLE workflow_screens ADD FOREIGN KEY (project_id) REFERENCES projects ON DELETE CASCADE;
      ALTER TABLE workflows ADD COLUMN project_id uuid;
      UPDATE workflows w SET project_id=p.project_id FROM workflow_projects p WHERE p.workflow_id=w.id;
      ALTER TABLE workflows ALTER COLUMN project_id SET NOT NULL,
        ADD FOREIGN KEY (project_id) REFERENCES projects ON DELETE CASCADE, ADD UNIQUE (project_id, id);
      ALTER TABLE workflow_revisions ADD COLUMN project_id uuid;
      UPDATE workflow_revisions r SET project_id=w.project_id FROM workflows w WHERE w.id=r.workflow_id;
      ALTER TABLE workflow_revisions ALTER COLUMN project_id SET NOT NULL,
        DROP CONSTRAINT workflow_revisions_workflow_fkey,
        DROP CONSTRAINT workflow_revisions_workflow_revision_key,
        ADD UNIQUE (project_id, workflow_id, revision),
        ADD FOREIGN KEY (project_id, workflow_id) REFERENCES workflows (project_id, id) ON DELETE CASCADE;
      DROP TABLE workflow_projects;
    `);
  }
}
