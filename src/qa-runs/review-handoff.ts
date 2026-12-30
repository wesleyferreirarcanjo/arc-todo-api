import { randomUUID } from 'node:crypto';
import type { MessagePort } from 'node:worker_threads';
import type { DataSource, EntityManager } from 'typeorm';
import { sampleText } from '../workflows/revisions';
import type { QaEnvironments } from './qa-permissions.module';
import { QaRun } from './qa-run.entity';
import type { QaSetup, ReviewStart } from './setup';
import { currentHandoff } from './decisions';

type Observation = {
  id: string; tabId: string; visible: boolean; href: string; persona: string;
  screenId: string; stateRef: string; build: string; fixtureRevision: string;
  owned: string[]; facts: string[];
};

function requireReview(ok: unknown): asserts ok {
  if (!ok) throw new Error('Review interrupted');
}

function exchange(port: MessagePort, command: object, expiresAt: number) {
  return new Promise<Observation>((resolve, reject) => {
    const id = randomUUID();
    const fail = () => {
      clearTimeout(timer);
      reject(new Error('Review tab unavailable'));
    };
    const timer = setTimeout(fail, expiresAt - Date.now());
    port.once('close', fail);
    port.once('message', (page: Observation) => {
      clearTimeout(timer);
      port.off('close', fail);
      if (page?.id === id) resolve(page);
      else fail();
    });
    port.postMessage({ ...command, id, expiresAt });
  });
}

// One private port per disposable tab. A committed claim survives lost replies:
// another start cannot replay an input whose outcome is no longer known.
export async function prepareHandoff(db: DataSource, setup: QaSetup, environments: QaEnvironments,
  start: ReviewStart, port: MessagePort) {
  const blocked = { ready: false as const, blocker: 'review-interrupted' };
  let claimed = false;
  try {
    const receipt = await setup.prepareReview(start);
    if (!receipt.ready) return receipt;
    const { runId, userId, projectId, branchId, leaseId, decisionId, fingerprint } = start;
    const lock = (tx: EntityManager) => tx.findOneOrFail(QaRun, {
      where: { id: runId, projectId, userId, active: true }, lock: { mode: 'pessimistic_write' },
    });
    const initial = await db.transaction(async tx => {
      const run = await lock(tx);
      const [b] = run.state.branches;
      requireReview(!b.reviewStarted && b.lease?.id === leaseId && b.id === branchId);
      b.reviewStarted = true;
      await tx.save(run);
      return run;
    });
    claimed = true;
    const { revision, budgets } = initial.state;
    const [branch] = initial.state.branches;
    const review = branch.isolated?.review;
    const tabId = branch.lease?.tabId;
    requireReview(review?.href && revision && tabId && branch.stepId === revision.draft.entry);
    const pin = review.binding.checkpoint;
    const draft = revision.draft;
    const limit = Math.min(draft.budgets.maxSteps, budgets?.maxSteps ?? Infinity);
    const deadline = Math.min(receipt.expiresAt, initial.createdAt.getTime() +
      Math.min(draft.budgets.timeoutMs, budgets?.timeoutMs ?? Infinity));
    requireReview(Number.isSafeInteger(limit) && limit > 0 && Number.isSafeInteger(deadline));
    const route = (target: string) => {
      const url = new URL(target, receipt.origin);
      requireReview(url.origin === receipt.origin && !url.username && !url.password);
      return url.href;
    };
    let href = route(review.href);
    let stepId = draft.entry;
    let seq = branch.seq;
    const seen = new Set<string>();
    while (seen.size < limit && !seen.has(stepId)) {
      seen.add(stepId);
      const step = draft.steps.find(s => s.id === stepId);
      const stop = stepId === pin.stepId;
      requireReview(step && !step.requiresAi && !step.sideEffects.length &&
        (stop ? step.action === 'manual' && step.checkpoint === 'manual' :
          step.checkpoint !== 'manual' && ['navigate', 'fill', 'select', 'check', 'click', 'assert'].includes(step.action)));
      const edges = draft.edges.filter(e => e.from === stepId);
      requireReview(stop || (edges.length === 1 && edges[0].condition === 'next'));
      requireReview(step.action !== 'fill' || sampleText(step.value));
      const nextHref = step.action === 'navigate' ? route(step.target) : href;
      const operation = ['navigate', 'assert', 'manual'].includes(step.action) ? 'navigate' : 'submit';
      const live = await environments.resolve(projectId, userId, pin.environment);
      const result = await db.transaction(async tx => {
        const run = await lock(tx);
        const { state } = run;
        const [b] = state.branches;
        requireReview(state.branches.length === 1 && b.id === branchId && b.lease?.id === leaseId &&
          b.lease.tabId === tabId && b.status === 'leased' && b.reviewStarted && b.seq === seq &&
          Number.isSafeInteger(seq) && seq >= 0 && b.persona === pin.persona && b.stepId === stepId &&
          !state.control?.paused && !state.control?.takeover && !state.control?.queued &&
          state.revision?.id === pin.revisionId && state.revision.workflowId === pin.workflowId &&
          b.isolated?.review?.binding.fingerprint === fingerprint && b.isolated.review.binding.decisionId === decisionId &&
          [state.environment, live].every(env => env.kind === 'test' && env.id === pin.environment &&
            env.projectId === projectId && env.deployedBuild === pin.build && env.origins.includes(receipt.origin) &&
            env.grants.some(g => g.workflowId === pin.workflowId && g.accountId === pin.persona &&
              g.origin === receipt.origin && g.operations.includes(operation))));
        const expiresAt = Math.min(deadline, b.lease.until, b.isolated.review.expiresAt);
        const until = Math.min(expiresAt, Date.now() + step.outcome.deadlineMs);
        requireReview(until > Date.now());
        const page = await exchange(port, {
          runId, branchId, tabId, seq, step, stop, href, nextHref, persona: pin.persona,
          build: pin.build, fixtureRevision: pin.fixtureRevision, owned: receipt.owned,
        }, until);
        requireReview(Date.now() < until && page.visible === true && page.tabId === tabId &&
          page.href === nextHref && page.persona === pin.persona && page.build === pin.build &&
          page.fixtureRevision === pin.fixtureRevision && Array.isArray(page.owned) &&
          receipt.owned.every(id => page.owned.includes(id)) && Array.isArray(page.facts) &&
          step.outcome.expected.length && step.outcome.expected.every(f => page.facts.includes(f)) &&
          !step.outcome.forbidden.some(f => page.facts.includes(f)));
        b.seq++;
        if (!stop) {
          b.stepId = edges[0].to;
          await tx.save(run);
          return null;
        }
        requireReview(page.screenId === step.screenId && page.stateRef === pin.expectedState);
        b.status = 'stopped';
        b.lease.until = expiresAt;
        b.reviewHandoff = {
          token: randomUUID(), checkpointBranchId: pin.branchId, userId, projectId, runId, branchId, leaseId, decisionId, fingerprint,
          seq: b.seq, tabId, href, expiresAt, stepId, stateRef: page.stateRef, persona: pin.persona,
          build: pin.build, environment: pin.environment, revisionId: pin.revisionId,
          workflowId: pin.workflowId, fixtureRevision: pin.fixtureRevision,
        };
        requireReview(currentHandoff(run, b.reviewHandoff.token, userId));
        await tx.save(run);
        return b.reviewHandoff;
      });
      if (result) {
        requireReview(Date.now() < result.expiresAt);
        return { ready: true as const, handoff: result };
      }
      href = nextHref;
      stepId = edges[0].to;
      seq++;
    }
    throw new Error('Review budget exhausted');
  } catch {
    if (claimed) await setup.prepareReview({ ...start, intent: 'cancel' });
    return blocked;
  } finally {
    port.close();
  }
}
