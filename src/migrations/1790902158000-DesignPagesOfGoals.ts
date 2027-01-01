import { MigrationInterface, QueryRunner } from 'typeorm';

/** Design pages an agent already drew for a goal are linked to it. Adds links only. */
export class DesignPagesOfGoals1790902158000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`INSERT INTO project_design_page_tasks(page_id, task_id)
      SELECT DISTINCT p.id, COALESCE(t.parent_task_id, t.id)
      FROM (SELECT id AS page_id, updated_task_ref AS ref FROM project_design_pages
            UNION SELECT page_id, task_ref FROM project_design_versions) named
      JOIN project_design_pages p ON p.id=named.page_id AND p.kind<>'components'
      JOIN project_designs d ON d.id=p.design_id
      JOIN projects pr ON pr.id=d.project_id
      JOIN tasks t ON t.project_id=pr.id
        AND ltrim(lower(trim(named.ref)), '#')=lower(pr.acronym) || '-' || t.task_number
      ON CONFLICT DO NOTHING`);
  }

  async down() {
    // The links cannot be told apart from those a person added, so they stay.
  }
}
