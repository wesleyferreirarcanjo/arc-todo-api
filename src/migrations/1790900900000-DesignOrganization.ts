import { MigrationInterface, QueryRunner } from 'typeorm';

export class DesignOrganization1790900900000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`
      CREATE TABLE project_design_folders (
        id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        design_id uuid NOT NULL REFERENCES project_designs ON DELETE CASCADE,
        parent_id uuid REFERENCES project_design_folders,
        name text NOT NULL,
        sort_order integer NOT NULL
      );
      CREATE INDEX ON project_design_folders(design_id);
      ALTER TABLE project_design_pages ADD COLUMN folder_id uuid REFERENCES project_design_folders;
      CREATE TABLE project_design_tags (
        id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        project_id uuid NOT NULL REFERENCES projects ON DELETE CASCADE,
        name text NOT NULL,
        color text NOT NULL
      );
      CREATE INDEX ON project_design_tags(project_id);
      CREATE TABLE project_design_page_tags (
        page_id uuid REFERENCES project_design_pages ON DELETE CASCADE,
        tag_id uuid REFERENCES project_design_tags ON DELETE CASCADE,
        PRIMARY KEY(page_id, tag_id)
      );
      CREATE TABLE project_design_page_tasks (
        page_id uuid REFERENCES project_design_pages ON DELETE CASCADE,
        task_id uuid REFERENCES tasks ON DELETE CASCADE,
        PRIMARY KEY(page_id, task_id)
      );

      INSERT INTO project_design_page_tasks(page_id, task_id)
      SELECT p.id, (array_agg(DISTINCT t.id))[1]
      FROM project_design_pages p
      JOIN project_designs d ON d.id = p.design_id
      JOIN projects pr ON pr.id = d.project_id
      CROSS JOIN LATERAL regexp_matches(lower(p.name), '(?<![a-z0-9_])#([a-z0-9]{3})-([0-9]+)(?![a-z0-9_])', 'g') ref
      JOIN tasks t ON t.project_id = pr.id AND t.task_number::text = ref[2]
      WHERE lower(pr.acronym) = ref[1]
      GROUP BY p.id, ref[2]
      HAVING count(DISTINCT t.id) = 1;
    `);
  }

  async down(runner: QueryRunner) {
    await runner.query(`
      DROP TABLE project_design_page_tasks, project_design_page_tags, project_design_tags;
      ALTER TABLE project_design_pages DROP COLUMN folder_id;
      DROP TABLE project_design_folders;
    `);
  }
}
