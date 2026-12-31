// The only place in the API that writes the address of a card.

/** The web has the same function in `src/lib/goals/oldLinks.ts`. */
export const goalAddress = (displayId: string) => `/goals?goal=${displayId.replace(/^#/, '').toLowerCase()}`;

/**
 * Where a notification about a card leads: the goal window when its project is on goals (a job opens its
 * goal, marked), else the old board. Never fails: the board address opens both.
 */
export async function cardUrl(db: { query(sql: string, parameters: unknown[]): Promise<any[]> }, taskId: string) {
  try {
    const [row] = await db.query(
      `WITH RECURSIVE up AS (
         SELECT id, parent_task_id, task_number, project_id, 0 AS depth FROM tasks WHERE id = $1
         UNION ALL
         SELECT t.id, t.parent_task_id, t.task_number, t.project_id, up.depth + 1 FROM tasks t
           JOIN up ON t.id = up.parent_task_id AND t.project_id = up.project_id WHERE up.depth < 10)
       SELECT up.id, up.task_number, p.acronym FROM up JOIN projects p ON p.id = up.project_id
       WHERE p.goals_since IS NOT NULL ORDER BY up.depth DESC LIMIT 1`,
      [taskId],
    );
    if (row) {
      const url = goalAddress(`${row.acronym}-${row.task_number}`);
      return row.id === taskId ? url : `${url}&job=${taskId}`;
    }
  } catch (error) {
    console.warn(`Could not build the goal address of ${taskId}: ${String(error)}`);
  }
  return `/board?task=${taskId}`;
}
