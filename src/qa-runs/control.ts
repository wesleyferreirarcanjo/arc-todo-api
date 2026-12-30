import { randomUUID } from 'node:crypto';
import { isUUID } from 'class-validator';
import type { QaRun } from './qa-run.entity';
import type { RunState } from './runner';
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
