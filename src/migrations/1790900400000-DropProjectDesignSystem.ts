import { MigrationInterface, QueryRunner } from 'typeorm';
import { ProjectDesignSystem1790800000000 } from './1790800000000-ProjectDesignSystem';

const TABLES = [
  'project_design_comments',
  'project_design_board_revisions',
  'project_design_boards',
  'project_design_systems',
];

export class DropProjectDesignSystem1790900400000 implements MigrationInterface {
  name = 'DropProjectDesignSystem1790900400000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Never drop data silently: stop the deploy when a retired table still has rows.
    for (const table of TABLES) {
      const [row] = (await queryRunner.query(
        `SELECT to_regclass('public.${table}') IS NOT NULL AS present`,
      )) as { present: boolean }[];
      if (!row.present) continue;
      const [count] = (await queryRunner.query(
        `SELECT COUNT(*)::int AS n FROM "${table}"`,
      )) as { n: number }[];
      if (count.n > 0) {
        throw new Error(
          `Refusing to drop "${table}": it still holds ${count.n} row(s). Export or confirm them first.`,
        );
      }
    }
    for (const table of TABLES) {
      await queryRunner.query(`DROP TABLE IF EXISTS "${table}"`);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await new ProjectDesignSystem1790800000000().up(queryRunner);
  }
}
