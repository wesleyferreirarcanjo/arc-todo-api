import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A design can be kept in another project of the same organization. Links the pages an agent drew
 * for a goal there, and the pages a goal's plan names by id. Adds links only.
 */
export class DesignPagesAcrossProjects1790902159000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`INSERT INTO project_design_page_tasks(page_id, task_id)
      SELECT DISTINCT p.id, COALESCE(t.parent_task_id, t.id)
      FROM (
        SELECT named.page_id, t.id AS task_id
        FROM (SELECT id AS page_id, updated_task_ref AS ref FROM project_design_pages
              UNION SELECT page_id, task_ref FROM project_design_versions) named
        JOIN projects pr ON ltrim(lower(trim(named.ref)), '#') LIKE lower(pr.acronym) || '-%'
        JOIN tasks t ON t.project_id=pr.id
          AND ltrim(lower(trim(named.ref)), '#')=lower(pr.acronym) || '-' || t.task_number
        UNION
        SELECT found.id[1]::uuid, t.id FROM tasks t
        CROSS JOIN LATERAL regexp_matches(lower(t.plan_code_description),
          '([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})', 'g') AS found(id)
      ) named
      JOIN tasks t ON t.id=named.task_id
      JOIN projects goal_project ON goal_project.id=t.project_id
      JOIN project_design_pages p ON p.id=named.page_id AND p.kind<>'components'
      JOIN project_designs d ON d.id=p.design_id
      JOIN projects home ON home.id=d.project_id AND home.organization_id=goal_project.organization_id
      ON CONFLICT DO NOTHING`);
  }

  async down() {
    // The links cannot be told apart from those a person added, so they stay.
  }
}
