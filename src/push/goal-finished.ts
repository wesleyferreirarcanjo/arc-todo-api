import { cardUrl } from '../goals/goal-address.util';
import type { PushService } from './push.service';

/**
 * "Finished", for a goal of a project on goals. It follows the status-change preference.
 * Moves between stages send nothing, and jobs are part of their goal.
 */
export async function notifyFinished(
  db: Parameters<typeof cardUrl>[0],
  push: PushService,
  goal: { id: string; title: string; createdById: string | null },
  projectName: string,
  displayId: string,
  actorUserId: string | null,
): Promise<void> {
  await push.notifyUser(goal.createdById, actorUserId, 'status_gate', {
    kind: 'status_gate',
    title: projectName,
    body: `Finished: ${goal.title}`,
    url: await cardUrl(db, goal.id),
    taskId: goal.id,
    displayId,
  });
}
