import { isDeepStrictEqual } from 'node:util';
import type { ReviewBinding } from '../tasks/verification-plan';
import type { reviewAttempt } from './decisions';
import { VerificationPolicy } from './verification-policy';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource, EntityManager, JsonContains } from 'typeorm';
import type { ProjectAccessService } from '../projects/project-access.service';
import { QaRun } from './qa-run.entity';
import type { RunState } from './runner';
import type { Viewers } from './control';
import type { Events } from './events';
import type { QaSetup } from './setup';
import type { QaEnvironments } from './qa-permissions.module';

type Branch = RunState['branches'][number];
type Context = {
  tabId?: string; stateRef?: string; guided?: boolean; expectedSeq?: number;
  role?: string; screen?: string; dataVersion?: string;
};
export type Reply = Context & {
  expectedSeq: number;
  result: 'confirmed' | 'issue' | 'change';
  evidenceRefs?: string[];
};
export type ReviewReply = {
  attempt: NonNullable<ReturnType<typeof reviewAttempt>>;
  result: Reply['result'];
  evidence: Partial<Record<'before' | 'after', string>>;
};

export function matchesReview(binding: ReviewBinding, attempt: ReviewReply['attempt'], reply: ReviewReply) {
  return isDeepStrictEqual(reply.attempt, attempt) && binding.answers.includes(reply.result) &&
    binding.evidence.every(key => typeof reply.evidence?.[key] === 'string' &&
      /^[\w.:-]{1,200}$/.test(reply.evidence[key]!));
}

export type Human = {
  exceptionId: string;
  seq: number;
  stepId: string;
  tabId: string;
  stateRef: string;
  prompt: string;
  expiresAt: number;
  result?: Reply['result'];
  evidenceRefs?: string[];
  answeredAt?: number;
};

export function requestHuman(state: RunState, b: Branch, prompt: string) {
  const page = b.page;
  if (!page || b.human?.some((item) => item.seq === b.seq)) return;
  const revision = state.revision;
  const index = revision?.draft.steps.findIndex((step) => step.id === b.stepId);
  const stateRef =
    state.options.browser === 'local' && revision
      ? 'revision:' + revision.revision + ':step:' + index
      : page.state;
  (b.human ??= []).push({
    exceptionId: randomUUID(),
    seq: b.seq,
    stepId: b.stepId,
    tabId: page.tabId,
    stateRef,
    prompt: prompt.slice(0, 500),
    expiresAt: Date.now() + (state.options.browser === 'remote' ? 120000 : 900000),
  });
}

function status(run: QaRun, b: Branch, item: Human) {
  if (item.result) return 'resolved';
  if (
    run.state.branches.some((x) =>
      ['stopped', 'budget', 'reset-failed', 'uncertain'].includes(x.status),
    )
  )
    return 'stopped';
  if (b.seq !== item.seq || b.stepId !== item.stepId || b.status !== 'manual') return 'stale';
  if (Date.now() >= Math.min(item.expiresAt, run.createdAt.getTime() + run.state.budgets.timeoutMs))
    return 'expired';
  return 'pending';
}

function summary(run: QaRun, b: Branch, item: Human) {
  const { revision, options } = run.state;
  return {
    exceptionId: item.exceptionId,
    ...(run.state.verification && { guided: true }),
    link: '?projectId=' + run.projectId + '&qaException=' + item.exceptionId,
    runId: run.id,
    branchId: b.id,
    seq: item.seq,
    sourceBinding: options.sourceBinding,
    expiresAt: Math.min(item.expiresAt, run.createdAt.getTime() + run.state.budgets.timeoutMs),
    browser: options.browser,
    workflowId: revision?.workflowId,
    revision: revision?.revision,
    stepIndex: revision?.draft.steps.findIndex((step) => step.id === item.stepId),
  };
}

export class Exceptions {
  constructor(
    private db: DataSource,
    private access: ProjectAccessService,
    private environments: QaEnvironments,
    private events: Events,
    private setup: QaSetup,
    private viewers: Viewers,
    private ready: (b: Branch, state: RunState) => void,
    private persist: (tx: EntityManager, run: QaRun) => Promise<void>,
    private verification: VerificationPolicy,
  ) {}
  async reviews(projectId: string, userId: string) {
    await this.access.assertProjectAccess(userId, projectId);
    const tx = this.db.manager;
    const epoch = await this.verification.reviewEpoch(tx, projectId);
    if (epoch === undefined) return [];
    const runs = await tx.find(QaRun, {
      where: { projectId, userId, state: JsonContains({ verification: { epoch }, branches: [{ status: 'manual' }] }) },
    });
    const rows = [];
    for (const run of runs) for (const b of run.state.branches) for (const item of b.human ?? []) {
      if (status(run, b, item) !== 'pending') continue;
      const review = await this.verification.review(tx, run, b, item);
      if (!review) continue;
      const { role, screen, dataVersion, discoverability } = review;
      rows.push({ ...summary(run, b, item), role, screen, dataVersion, discoverability, stateRef: item.stateRef });
    }
    return rows;
  }

  async list(projectId: string, userId: string) {
    await this.access.assertProjectAccess(userId, projectId);
    const runs = await this.db.manager.find(QaRun, {
      where: { projectId, userId, state: JsonContains({ branches: [{ status: 'manual' }] }) },
    });
    return runs.flatMap((run) =>
      run.state.branches.flatMap((b) =>
        (b.human ?? [])
          .filter((item) => status(run, b, item) === 'pending')
          .map((item) => summary(run, b, item)),
      ),
    );
  }
  open(projectId: string, userId: string, id: string, context: Context) {
    return this.visit(projectId, userId, id, context);
  }
  async resolveHuman(projectId: string, userId: string, id: string, reply: Reply) {
    const refs = reply?.evidenceRefs ?? [];
    if (
      !['confirmed', 'issue', 'change'].includes(reply?.result) ||
      !Number.isSafeInteger(reply.expectedSeq) ||
      !Array.isArray(refs) ||
      refs.length > 10 ||
      !refs.every((ref) => typeof ref === 'string' && /^[\w.:-]{1,200}$/.test(ref))
    )
      throw new BadRequestException();
    const result = await this.visit(projectId, userId, id, reply, reply);
    if ('cleanup' in result && result.cleanup) await this.setup?.cleanup(result.cleanup);
    return { status: result.status };
  }
  private async visit(
    projectId: string,
    userId: string,
    id: string,
    context: Context,
    reply?: Reply,
  ) {
    await this.access.assertProjectAccess(userId, projectId);
    return this.db.transaction(async (tx) => {
      const run = await tx.findOne(QaRun, {
        where: {
          projectId,
          userId,
          state: JsonContains({ branches: [{ human: [{ exceptionId: id }] }] }),
        },
        lock: { mode: 'pessimistic_write' },
      });
      const b = run?.state.branches.find((branch) =>
        branch.human?.some((item) => item.exceptionId === id),
      );
      const item = b?.human?.find((h) => h.exceptionId === id);
      if (!run || !b || !item) throw new NotFoundException();
      const current = status(run, b, item);
      if (current !== 'pending')
        return { status: reply && (context.guided || current !== 'stopped') ? 'stale' : current };
      const { state } = run;
      const guided = state.verification !== undefined;
      if (guided !== (context?.guided === true) || (!guided && reply?.result === 'change'))
        return { status: 'stale' };
      const review = guided ? await this.verification.review(tx, run, b, item) : undefined;
      if (guided && (!review || context.expectedSeq !== item.seq || context.stateRef !== item.stateRef ||
          context.role !== review.role || context.screen !== review.screen || context.dataVersion !== review.dataVersion ||
          (reply && (reply.evidenceRefs?.length !== 1 || reply.evidenceRefs[0] !== review.evidenceRef))))
        return { status: 'stale' };
      const remote = state.options.browser === 'remote';
      const key = run.id + ':' + b.id;
      if (remote) this.viewers.watch(key);
      const env = await this.environments.resolve(projectId, userId, state.environment.id);
      const view = this.viewers.get(key, b);
      if (
        env.deployedBuild !== state.environment.deployedBuild ||
        env.kind !== state.environment.kind ||
        (remote && (!view || view.tabId !== item.tabId || view.state !== item.stateRef)) ||
        ((!remote || reply) &&
          (context?.tabId !== item.tabId || context?.stateRef !== item.stateRef)) ||
        status(run, b, item) !== 'pending'
      )
        return { status: reply ? 'stale' : 'unavailable' };
      if (review && !view?.frame) return { status: reply ? 'stale' : 'unavailable' };
      if (!reply)
        return {
          ...summary(run, b, item),
          status: 'pending',
          ...(review ?? {}),
          prompt: review?.discoverability ? review.goal : item.prompt,
          tabId: item.tabId,
          stateRef: item.stateRef,
          allowed: review ? ['confirmed', 'change', 'issue'] : ['confirmed', 'issue'],
          frame: view?.frame,
        };
      if (reply.expectedSeq !== b.seq) return { status: 'stale' };
      const step = state.revision?.draft.steps.find((s) => s.id === b.stepId);
      const confirmed = reply.result === 'confirmed';
      const edges = state.revision?.draft.edges.filter((e) => e.from === b.stepId) ?? [];
      if (confirmed && step?.action === 'manual' && edges.length !== 1) return { status: 'stale' };
      Object.assign(item, {
        result: reply.result,
        evidenceRefs: reply.evidenceRefs ?? [],
        answeredAt: Date.now(),
      });
      if (confirmed) b.approvals.push({ seq: b.seq, userId, at: Date.now() });
      b.seq++;
      if (!confirmed) b.status = 'failed';
      else if (step?.action === 'manual') {
        const edge = edges[0];
        b.attempts.push({
          stepId: b.stepId,
          action: 'manual',
          at: Date.now(),
          worker: 'human',
          result: 'passed',
          seq: b.seq,
          nextStepId: edge.to,
          evidenceRef: reply.evidenceRefs?.[0],
        });
        if (
          edge.maxVisits &&
          b.attempts.filter((a) => a.stepId === b.stepId && a.nextStepId === edge.to).length >
            edge.maxVisits
        )
          b.status = 'failed';
        else {
          b.stepId = edge.to;
          b.retries = b.stalled = 0;
          this.ready(b, state);
        }
      } else {
        if (step?.requiresAi && state.options.mode === 'assisted')
          b.decision = { action: step.action, state: item.stateRef, expiresAt: item.expiresAt };
        b.status = step?.requiresAi && state.options.mode === 'offline' ? 'ai' : 'ready';
      }
      if (remote && b.status === 'ready') b.resume = { tabId: item.tabId, state: item.stateRef };
      await this.events.append(tx, run, b, 'human-' + reply.result);
      await this.persist(tx, run);
      return {
        status: b.status === 'failed' ? 'stopped' : 'resumed',
        cleanup: state.branches.every((x) => ['passed', 'failed'].includes(x.status))
          ? run.id
          : undefined,
      };
    });
  }
}
