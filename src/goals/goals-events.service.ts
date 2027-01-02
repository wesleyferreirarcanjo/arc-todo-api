import { Injectable } from '@nestjs/common';
import { Subject } from 'rxjs';

export type GoalsEvent =
  | { type: 'goal'; projectId: string; goalId: string }
  | { type: 'need'; projectId: string; data: Record<string, unknown> }
  | { type: 'idea'; projectId: string; ideaId: string };

/**
 * What changed, for `GET /goals/stream`. Emit after the commit, never inside the transaction.
 * ponytail: in-process bus, one API copy; several need Postgres LISTEN/NOTIFY.
 */
@Injectable()
export class GoalsEventsService {
  readonly events$ = new Subject<GoalsEvent>();

  goal(projectId: string, goalId: string): void {
    this.events$.next({ type: 'goal', projectId, goalId });
  }

  need(projectId: string, data: Record<string, unknown>): void {
    this.events$.next({ type: 'need', projectId, data });
  }

  idea(projectId: string, ideaId: string): void {
    this.events$.next({ type: 'idea', projectId, ideaId });
  }
}
