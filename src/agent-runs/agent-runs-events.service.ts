import { Injectable, MessageEvent } from '@nestjs/common';
import { Observable, Subject, merge, timer } from 'rxjs';
import { map } from 'rxjs/operators';
import { SSE_HEARTBEAT_MS, heartbeatSseMessage } from '../qa-queue/qa-queue-sse.util';
import { toRunOut, type AgentRunState } from './agent-runs.util';

export type RunEvent = { run: AgentRunState; ownerName: string };

/**
 * In-process per-project SSE bus for agent runs.
 * ponytail: multi-replica needs Postgres LISTEN/NOTIFY (no Redis today).
 * Single Coolify instance is fine.
 */
@Injectable()
export class AgentRunsEventsService {
  private readonly subjects = new Map<string, Subject<RunEvent>>();
  /** Every project's runs, for the stream one person opens (GET /goals/stream). */
  readonly all$ = new Subject<RunEvent>();

  stream(projectId: string, viewerId: string): Observable<MessageEvent> {
    const subject = this.subjectFor(projectId);
    const events$ = new Observable<RunEvent>((subscriber) => {
      const sub = subject.subscribe(subscriber);
      return () => {
        sub.unsubscribe();
        if (!subject.observed) {
          this.subjects.delete(projectId);
          subject.complete();
        }
      };
    }).pipe(
      map(
        (event) =>
          ({
            type: 'run',
            data: toRunOut(event.run, event.ownerName, viewerId),
          }) as MessageEvent,
      ),
    );
    const heartbeat$ = timer(0, SSE_HEARTBEAT_MS).pipe(
      map(() => heartbeatSseMessage() as MessageEvent),
    );
    return merge(heartbeat$, events$);
  }

  emit(run: AgentRunState, ownerName: string): void {
    this.subjects.get(run.projectId)?.next({ run, ownerName });
    this.all$.next({ run, ownerName });
  }

  private subjectFor(projectId: string): Subject<RunEvent> {
    let subject = this.subjects.get(projectId);
    if (!subject) {
      subject = new Subject<RunEvent>();
      this.subjects.set(projectId, subject);
    }
    return subject;
  }
}
