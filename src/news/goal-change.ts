import { Logger } from '@nestjs/common';

const logger = new Logger('News');

/**
 * Puts a finished goal in News, once. Finished again after a reopening, the same entry comes back on top
 * as people left it: an edited text stays, and one taken down stays down.
 * Never fails: the goal is finished with or without its entry.
 */
export async function publishChange(
  db: { query(sql: string, parameters: unknown[]): Promise<unknown> },
  goal: { id: string; projectId: string; title: string; goalObjective: string | null },
): Promise<void> {
  try {
    await db.query(
      `INSERT INTO news_entries (project_id, kind, task_id, title, body) VALUES ($1, 'change', $2, $3, $4)
       ON CONFLICT (task_id) DO UPDATE SET published_at = now()`,
      [goal.projectId, goal.id, goal.title, goal.goalObjective ?? ''],
    );
  } catch (error) {
    logger.error(`Could not put goal ${goal.id} in News`, error instanceof Error ? error.stack : String(error));
  }
}
