import { randomUUID } from 'node:crypto';
import { isUUID } from 'class-validator';
import type { QaRun } from './qa-run.entity';
import type { RunState } from './runner';
import type { ReviewCursor } from './run-state';
import type { ReviewHandoff, createReviewResponder } from './decisions';
import type { QaSetup } from './setup';
import { isDeepStrictEqual } from 'node:util';
type Branch = RunState['branches'][number];
export type Command = {
  command: string;
  expectedSeq: number;
  commandId: string;
  branchId?: string;
  leaseId?: string;
  challengeId?: string;
  instruction?: string;
};
export type View = {
  worker: string;
  branchId: string;
  tabId: string;
  state: string;
  frame?: string;
};
export type Control = {
  ids: string[];
  paused?: boolean;
  instruction?: string;
  takeover?: { id: string; until: number; tabId: string; branchId: string };
  queued?: { state: string; tabId: string; manual: boolean };
};
export function activeBranch(state: RunState) {
  return (
    state.branches.find((b) => b.lease) ??
    state.branches.find(
      (b) => !['passed', 'failed', 'decision', 'pending-diagnosis'].includes(b.status),
    ) ??
    state.branches[0]
  );
}
export function held(c?: Control) {
  return c?.takeover && c.takeover.until > Date.now() ? c.takeover : undefined;
}

// Private rehearsal capability. The launcher captures the chosen rows at the
// deliberate start and supplies a fresh, actor-scoped ReviewInbox read each time.
export function reviewContinuation<T extends ReviewCursor & {
  readiness: string; skipped: boolean; deferred: boolean;
}>(userId: string, selected: ReviewCursor[], read: (actor: string) => Promise<T[]>,
  setup: Pick<QaSetup, 'prepareReview'>) {
  const scope = structuredClone(selected);
  async function next(item: ReviewCursor, id: string) {
    const matches = (row: ReviewCursor) => row.projectId === item.projectId &&
      row.taskId === item.taskId && row.revision === item.revision;
    const pins = scope.find(matches)?.decisions;
    const row = (await read(userId)).find(matches);
    const allowed = row?.decisions.filter(d => [pins, item.decisions].every(set =>
      set?.some(pin => pin.decisionId === d.decisionId && pin.fingerprint === d.fingerprint &&
        pin.exceptionId === d.exceptionId))) ?? [];
    const live = allowed.find(d => d.decisionId === id);
    if (!row || row.readiness !== 'ready' || row.skipped || row.deferred || !live)
      throw Error('Refresh review scope');
    return { ...row, decisions: [live, ...allowed.filter(d => d !== live)] };
  }
  function respond(item: ReviewCursor, handoff: ReviewHandoff, send: ReturnType<typeof createReviewResponder>) {
    const h = structuredClone(handoff);
    let released = false;
    return async (actual: ReviewHandoff, response: Parameters<typeof send>[1]) => {
      if (!isDeepStrictEqual(actual, h) || h.userId !== userId || h.projectId !== item.projectId ||
          (await next(item, h.decisionId)).decisions[0].fingerprint !== h.fingerprint)
        throw Error('Review changed');
      const receipt = await send(h, response);
      if (response.result === 'help') return;
      const a = receipt?.attempt;
      if (!receipt || receipt.userId !== userId || !a || a.runId !== h.runId || a.seq !== h.seq ||
          a.decisionId !== h.decisionId || a.fingerprint !== h.fingerprint || a.stateRef !== h.stateRef ||
          a.build !== h.build || a.fixtureRevision !== h.fixtureRevision) throw Error('Stale review receipt');
      const { projectId, runId, branchId, leaseId, decisionId, fingerprint } = h;
      if (!released) {
        const result = await setup.prepareReview({ intent: 'cancel', userId, projectId, runId,
          branchId, leaseId, decisionId, fingerprint });
        if (!result.ready && result.blocker === 'cancelled') released = true;
      }
      return { ...receipt, cleanup: { runId, released } };
    };
  }
  return { next, respond };
}

// ponytail: ephemeral masked frames require API affinity. Use a TTL cache for multiple replicas.
export class Viewers {
  private watches = new Map<string, { until: number; view?: View; at?: number }>();
  watch(id: string) {
    let entry = this.watches.get(id);
    if (!entry) {
      entry = { until: 0 };
      this.watches.set(id, entry);
      const expire = () => {
        const left = entry!.until - Date.now();
        if (left > 0) setTimeout(expire, left).unref();
        else this.watches.delete(id);
      };
      setTimeout(expire, 5000).unref();
    }
    entry.until = Date.now() + 5000;
  }
  get(id: string, b: Branch) {
    const e = this.watches.get(id);
    return e?.view?.branchId === b.id && (e.at ?? 0) > Date.now() - 3500 && e.until > Date.now()
      ? e.view
      : undefined;
  }
  publish(id: string, v: View) {
    const e = this.watches.get(id);
    if (!e || e.until <= Date.now()) return false;
    if (
      v.state &&
      /^[a-f0-9]{64}$/.test(v.state) &&
      (!v.frame || (v.frame.length <= 900000 && /^iVBORw0KGgo[A-Za-z0-9+/]+=*$/.test(v.frame)))
    ) {
      e.view = v;
      e.at = Date.now();
    }
    return true;
  }
}
export function parkVerification(run: QaRun) {
  if (!run.state.verification) return false;
  let changed = false;
  for (const branch of run.state.branches) {
    if (['passed', 'failed', 'budget', 'reset-failed', 'uncertain', 'stopped'].includes(branch.status)) continue;
    // A worker may have sent a write before the stop. Never requeue its lease.
    branch.status = branch.lease?.writePermitted ? 'uncertain' : 'stopped';
    delete branch.lease;
    delete branch.challenge;
    delete branch.request;
    delete branch.decision;
    branch.seq++;
    changed = true;
  }
  if (changed) {
    run.active = false;
    run.state.control = { ids: run.state.control?.ids ?? [], paused: true };
  }
  return changed;
}

export function change(
  run: QaRun,
  b: Branch,
  input: Command,
  view: View | undefined,
  approve: () => void,
) {
  const { command, expectedSeq, commandId, leaseId, branchId, instruction } = input;
  const state = run.state;
  const c: Control = state.control ?? { ids: [] };
  const owner = held(c);
  const denied = { status: 'denied' };
  if (!isUUID(commandId)) return denied;
  if (expectedSeq !== (state.lastSeq ?? 0) || c.ids.includes(commandId)) return { status: 'stale' };
  if (
    state.branches.some((x) => x.status === 'stopped') ||
    (c.ids.length >= 4096 && command !== 'stop')
  )
    return denied;
  if (
    command !== 'stop' &&
    (['failed', 'passed', 'budget', 'uncertain', 'reset-failed'].includes(b.status) ||
      (owner && owner.id !== leaseId))
  )
    return denied;
  let issued: string | undefined;
  switch (command) {
    case 'pause':
      if (c.paused) return denied;
      c.paused = true;
      delete c.queued;
      break;
    case 'amend':
      if (
        !c.paused ||
        b.lease ||
        c.queued ||
        typeof instruction !== 'string' ||
        !instruction.trim() ||
        instruction.length > 1000 ||
        state.options.mode !== 'assisted'
      )
        return denied;
      c.instruction = instruction.trim();
      delete b.decision;
      if (b.request) {
        delete b.request;
        b.status = 'ready';
        b.seq++;
      }
      break;
    case 'take':
      if (!c.paused || owner || b.lease || !view || !['ready', 'manual'].includes(b.status))
        return denied;
      issued = randomUUID();
      c.takeover = { id: issued, until: Date.now() + 10000, tabId: view.tabId, branchId: b.id };
      delete c.queued;
      break;
    case 'release':
      if (!owner || b.lease) return denied;
      delete c.takeover;
      delete c.queued;
      break;
    case 'resume':
      if (!c.paused || b.lease || owner || !['reset', 'ready', 'decision'].includes(b.status))
        return denied;
      if (b.status !== 'reset') {
        if (!view) return denied;
        c.queued = { state: view.state, tabId: view.tabId, manual: false };
      }
      c.paused = false;
      delete c.takeover;
      break;
    case 'input': {
      const step = state.revision?.draft.steps.find((s) => s.id === b.stepId);
      if (
        !owner ||
        !view ||
        view.tabId !== owner.tabId ||
        owner.branchId !== b.id ||
        branchId !== b.id ||
        b.status !== 'ready' ||
        c.queued ||
        !step ||
        step.requiresAi ||
        !['click', 'fill', 'select', 'check', 'navigate'].includes(step.action)
      )
        return denied;
      c.queued = { state: view.state, tabId: view.tabId, manual: true };
      break;
    }
    case 'approve':
    case 'deny':
      if (b.status === 'manual' && branchId === b.id && !owner) {
        if (command === 'deny') break;
        if (b.human?.at(-1)?.seq === b.seq) return denied;
        b.approvals.push({ seq: b.seq++, userId: run.userId, at: Date.now() });
        b.status = 'ready';
        break;
      }
      if (
        !b.challenge ||
        input.challengeId !== b.challenge.id ||
        !b.lease ||
        b.lease.until <= Date.now() ||
        b.challenge.approval
      )
        return denied;
      if (command === 'approve') approve();
      else {
        delete b.challenge;
        b.lease.refused = true;
      }
      break;
    case 'stop':
      c.paused = true;
      delete c.queued;
      delete c.takeover;
      break;
    default:
      return denied;
  }
  c.ids.push(commandId);
  state.control = c;
  return {
    status: 'accepted',
    leaseId: issued,
    cancel: command === 'stop' || (command === 'deny' && b.status === 'manual'),
  };
}
