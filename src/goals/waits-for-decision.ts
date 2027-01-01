import type { EntityManager } from 'typeorm';

/** Whether a question of this goal waits for a person's choice. Such a goal is never Ready. */
export async function waitsForDecision(manager: Pick<EntityManager, 'query'>, goalId: string): Promise<boolean> {
  const rows = await manager.query(
    `SELECT 1 FROM goal_needs WHERE task_id=$1 AND kind='decide' AND state='open' LIMIT 1`,
    [goalId],
  );
  return rows.length > 0;
}
