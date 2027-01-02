/** Pure agent-run logic shared by the service and its self-check. */
import { createHash } from 'crypto';
import { STOPPED_REASON } from '../goals/goal-jobs.util';

export const AGENT_RUN_ACTIVE_MS = 90_000;
/** An agent may think or edit for minutes between two calls: this long it is still listed, as quiet. */
export const AGENT_RUN_RECENT_MS = 10 * 60_000;
export const AGENT_RUN_TEXT_MAX = 500;

export type AgentRunMessageKind = 'stop' | 'redirect';
export type AgentSignalKind = 'working' | 'ended' | 'lost';

export type AgentRunMessage = {
  id: string;
  kind: AgentRunMessageKind;
  text: string;
  created_at: string;
  delivered_at: string | null;
};

export type AgentRunState = {
  id: string;
  userId: string;
  projectId: string;
  mcpSessionId: string;
  agentName: string;
  lastTool: string;
  taskId: string | null;
  designPageId: string | null;
  messages: AgentRunMessage[];
  startedAt: Date;
  lastSeenAt: Date;
  endedAt: Date | null;
  jobId?: string | null;
  state?: string | null;
  step?: string | null;
  reason?: string | null;
  label?: string;
  jobTitle?: string | null;
  signalAt?: Date | null;
  endKind?: 'ended' | 'lost' | null;
};

export type AgentRunOut = {
  id: string;
  project_id: string;
  agent_name: string;
  owner_name: string;
  is_mine: boolean;
  last_tool: string;
  task_id: string | null;
  design_page_id: string | null;
  last_seen_at: string;
  pending: number;
  last_delivered_at: string | null;
  job_id: string | null;
  state: string | null;
  step: string | null;
  label: string;
  job_title: string | null;
  signal: boolean;
  ended_at: string | null;
  end_kind: 'ended' | 'lost' | null;
  stopping: boolean;
  /** It heard the person's Stop. Others on the goal may still work. */
  stopped: boolean;
};

export type HeartbeatRefs = {
  mcpSessionId: string;
  agentName: string;
  tool: string;
  taskId: string | null;
  designPageId: string | null;
};

export const STOP_TEXT =
  'The user asked you to stop. Finish no further steps and reply to the user.';

export function isActiveRun(
  run: Pick<AgentRunState, 'lastSeenAt' | 'endedAt'>,
  now: Date,
): boolean {
  return (
    run.endedAt === null &&
    now.getTime() - run.lastSeenAt.getTime() <= AGENT_RUN_ACTIVE_MS
  );
}

/** Only the hash of a signal key is stored. */
export function hashSignalKey(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}

/** Upsert in memory: refs stick until the agent names a new task or page. */
export function applyHeartbeat(
  existing: AgentRunState | null,
  base: Pick<AgentRunState, 'id' | 'userId' | 'projectId'>,
  refs: HeartbeatRefs,
  now: Date,
): AgentRunState {
  const run: AgentRunState = existing ?? {
    ...base,
    mcpSessionId: refs.mcpSessionId,
    agentName: refs.agentName,
    lastTool: refs.tool,
    taskId: null,
    designPageId: null,
    messages: [],
    startedAt: now,
    lastSeenAt: now,
    endedAt: null,
  };
  return {
    ...run,
    agentName: refs.agentName,
    lastTool: refs.tool,
    taskId: refs.taskId ?? run.taskId,
    designPageId: refs.designPageId ?? run.designPageId,
    lastSeenAt: now,
    endedAt: null,
    endKind: null,
  };
}

/** Marks every undelivered message delivered and returns the ones to send. */
export function takeUndelivered(
  messages: AgentRunMessage[],
  now: Date,
): { messages: AgentRunMessage[]; delivered: AgentRunMessage[] } {
  const delivered = messages.filter((m) => m.delivered_at === null);
  if (!delivered.length) return { messages, delivered };
  const at = now.toISOString();
  return {
    messages: messages.map((m) =>
      m.delivered_at === null ? { ...m, delivered_at: at } : m,
    ),
    delivered,
  };
}

export function messageText(message: Pick<AgentRunMessage, 'kind' | 'text'>): string {
  return message.kind === 'stop' ? STOP_TEXT : message.text;
}

export function toRunOut(
  run: AgentRunState,
  ownerName: string,
  viewerId: string,
): AgentRunOut {
  const delivered = run.messages
    .map((m) => m.delivered_at)
    .filter((at): at is string => at !== null)
    .sort();
  return {
    id: run.id,
    project_id: run.projectId,
    agent_name: run.agentName,
    owner_name: ownerName,
    is_mine: run.userId === viewerId,
    last_tool: run.lastTool,
    task_id: run.taskId,
    design_page_id: run.designPageId,
    last_seen_at: run.lastSeenAt.toISOString(),
    pending: run.messages.filter((m) => m.delivered_at === null).length,
    last_delivered_at: delivered[delivered.length - 1] ?? null,
    job_id: run.jobId ?? null,
    state: run.state ?? null,
    step: run.step ?? null,
    label: run.label ?? '',
    job_title: run.jobTitle ?? null,
    signal: !!run.signalAt,
    ended_at: run.endedAt?.toISOString() ?? null,
    end_kind: run.endKind ?? null,
    stopping: run.messages.some((m) => m.kind === 'stop' && m.delivered_at === null),
    stopped: run.reason === STOPPED_REASON,
  };
}

if (require.main === module) {
  const t0 = new Date('2026-12-19T10:00:00Z');
  const t1 = new Date(t0.getTime() + 5_000);
  const base = { id: 'r1', userId: 'u1', projectId: 'p1' };
  const refs: HeartbeatRefs = {
    mcpSessionId: 's1',
    agentName: 'Codex',
    tool: 'apply_design_ops',
    taskId: null,
    designPageId: 'page1',
  };
  const first = applyHeartbeat(null, base, refs, t0);
  const second = applyHeartbeat(first, base, { ...refs, tool: 'get_task', designPageId: null, taskId: 't9' }, t1);
  const queued: AgentRunMessage = {
    id: 'm1',
    kind: 'redirect',
    text: 'Use the blue token',
    created_at: t1.toISOString(),
    delivered_at: null,
  };
  const once = takeUndelivered([queued], t1);
  const twice = takeUndelivered(once.messages, t1);
  const stale = { ...second, lastSeenAt: new Date(t1.getTime() - 91_000) };
  const checks: Array<[string, boolean]> = [
    ['upsert keeps one run id', second.id === first.id && second.startedAt === t0],
    ['upsert updates tool and seen', second.lastTool === 'get_task' && second.lastSeenAt === t1],
    ['refs stick', second.designPageId === 'page1' && second.taskId === 't9'],
    ['redirect delivered once', once.delivered.length === 1 && messageText(once.delivered[0]) === 'Use the blue token'],
    ['second take is empty', twice.delivered.length === 0],
    ['stop text', messageText({ kind: 'stop', text: '' }) === STOP_TEXT],
    ['fresh run active', isActiveRun(second, t1)],
    ['91s old run excluded', !isActiveRun(stale, t1)],
    ['ended run excluded', !isActiveRun({ ...second, endedAt: t1 }, t1)],
    [
      'out pending and delivered',
      toRunOut({ ...second, messages: once.messages }, 'wes', 'u1').pending === 0 &&
        toRunOut({ ...second, messages: once.messages }, 'wes', 'u1').last_delivered_at === t1.toISOString() &&
        toRunOut({ ...second, messages: [queued] }, 'wes', 'u2').pending === 1,
    ],
    [
      'a call clears the end',
      applyHeartbeat({ ...second, endedAt: t1, endKind: 'lost' }, base, refs, t1).endKind === null,
    ],
    [
      'out signs',
      (() => {
        const ended = toRunOut(
          { ...second, label: 'h1', jobTitle: 'API', signalAt: t0, endedAt: t1, endKind: 'ended' },
          'wes',
          'u1',
        );
        const bare = toRunOut(second, 'wes', 'u1');
        const stop: AgentRunMessage = { ...queued, kind: 'stop' };
        return (
          ended.label === 'h1' && ended.job_title === 'API' && ended.signal && ended.end_kind === 'ended' &&
          ended.ended_at === t1.toISOString() && bare.label === '' && bare.job_title === null && !bare.signal &&
          bare.ended_at === null && bare.end_kind === null && !bare.stopping &&
          toRunOut({ ...second, messages: [stop] }, 'wes', 'u1').stopping &&
          !toRunOut({ ...second, messages: takeUndelivered([stop], t1).messages }, 'wes', 'u1').stopping
        );
      })(),
    ],
    ['is_mine per viewer', toRunOut(second, 'wes', 'u1').is_mine && !toRunOut(second, 'wes', 'u2').is_mine],
  ];
  const failed = checks.filter(([, ok]) => !ok);
  if (failed.length) {
    console.error('agent-runs.util failed:', failed.map(([name]) => name).join(', '));
    process.exit(1);
  }
  console.log(`agent-runs.util ok (${checks.length})`);
}
