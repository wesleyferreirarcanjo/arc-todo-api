import { isUUID } from 'class-validator';
import type { ReviewBinding } from '../tasks/verification-plan';
import { VerificationPolicy } from './verification-policy';
import { matchesReview, requestHuman, ReviewReply } from './exceptions';
import { classifications } from './diagnosis';
import { QaSetup } from './setup';
import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource, JsonContains, Raw } from 'typeorm';
import { ProjectAccessService } from '../projects/project-access.service';
import { PushService } from '../push/push.service';
import { Events } from './events';
import { QaRun } from './qa-run.entity';

export type ReviewObservation = Omit<ReviewBinding['checkpoint'], 'expectedState'> & {
  stateRef: string; runId: string; seq: number;
};

// Bind only a current observation. This never prepares a page or requests a decision.
export function reviewAttempt(binding: ReviewBinding, observed: ReviewObservation) {
  const pin = binding.checkpoint;
  if (binding.version !== 1 || !isUUID(observed?.runId) || !Number.isSafeInteger(observed.seq) || observed.seq < 0 ||
      observed.workflowId !== pin.workflowId || observed.revisionId !== pin.revisionId ||
      observed.branchId !== pin.branchId || observed.stepId !== pin.stepId ||
      observed.persona !== pin.persona || observed.environment !== pin.environment ||
      observed.build !== pin.build || observed.fixtureRevision !== pin.fixtureRevision ||
      observed.stateRef !== pin.expectedState) return null;
  return { decisionId: binding.decisionId, fingerprint: binding.fingerprint, runId: observed.runId,
    seq: observed.seq, stateRef: observed.stateRef, build: observed.build, fixtureRevision: observed.fixtureRevision };
}

export function reviewStatus(binding: ReviewBinding, observed: ReviewObservation, reply?: ReviewReply) {
  const attempt = reviewAttempt(binding, observed);
  if (!attempt) return 'blocked';
  return reply && matchesReview(binding, attempt, reply) ? 'resolved' : 'pending';
}

const roles = new Set([
  'button',
  'link',
  'textbox',
  'combobox',
  'checkbox',
  'radio',
  'heading',
  'alert',
  'status',
  'option',
  'input',
  'select',
  'a',
]);
export type DecisionRequest = ReturnType<typeof requestDecision>;

export function requestDecision(
  runId: string,
  branchId: string,
  seq: number,
  purpose: string,
  evidenceRefs: string[],
  action: string,
  state: string,
  observed: string[] = [],
) {
  if (
    !/^[a-f0-9]{64}$/.test(state) ||
    !Array.isArray(observed) ||
    observed.length > 16 ||
    !observed.every((r) => roles.has(r))
  )
    throw new BadRequestException('Invalid decision observation');
  return {
    requestId: randomUUID(),
    runId,
    branchId,
    seq,
    purpose: purpose.slice(0, 500),
    evidenceRefs,
    allowedActions: [action, 'unresolved'],
    expiresAt: Date.now() + 120000,
    pageData: { state, roles: [...new Set(observed)] },
  };
}

@Injectable()
export class Decisions {
  private timer?: NodeJS.Timeout;
  constructor(
    private db: DataSource,
    private access: ProjectAccessService,
    private events: Events,
    private push: PushService,
    private setup: QaSetup,
    private verification: VerificationPolicy,
  ) {}
  onModuleInit() {
    const poll = async () => {
      try {
        await this.expire();
      } catch (error) {
        Logger.error(error, 'QA decisions');
      }
      if (this.timer) this.timer = setTimeout(poll, 1000);
    };
    this.timer = setTimeout(poll, 0);
  }
  onModuleDestroy() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  async pending(projectId: string, userId: string, cursor = '') {
    await this.access.assertProjectAccess(userId, projectId);
    const rows = await this.db.manager.find(QaRun, {
      where: ['decision', 'pending-diagnosis'].map((status) => ({
        projectId,
        userId,
        state: JsonContains({ branches: [{ status }] }),
      })),
    });
    const requests = rows
      .flatMap((run) =>
        run.state.branches.flatMap((b) => {
          const req = b.request;
          if (
            !req ||
            !['decision', 'pending-diagnosis'].includes(b.status) ||
            req.requestId <= cursor
          )
            return [];
          const history = b.attempts
            .slice(-6)
            .map(({ stepId, action, result }) => ({ stepId, action, result }));
          return [{ ...req, persona: b.persona, status: b.status, history }];
        }),
      )
      .sort((a, b) => (a.requestId < b.requestId ? -1 : 1));
    return {
      requests: requests.slice(0, 20),
      cursor: requests.length > 20 ? requests[19].requestId : null,
    };
  }
  answer(projectId: string, userId: string, id: string, seq: number, response: { action: string }) {
    if (typeof response?.action !== 'string') throw new BadRequestException();
    return this.resolve(projectId, userId, id, seq, response.action);
  }
  reclaim(projectId: string, userId: string, id: string, seq: number) {
    return this.resolve(projectId, userId, id, seq);
  }
  private async resolve(
    projectId: string,
    userId: string,
    id: string,
    seq: number,
    action?: string,
  ) {
    await this.access.assertProjectAccess(userId, projectId);
    const outcome = await this.db.transaction(async (tx) => {
      const run = await tx.findOne(QaRun, {
        where: {
          projectId,
          userId,
          state: JsonContains({ branches: [{ request: { requestId: id } }] }),
        },
        lock: { mode: 'pessimistic_write' },
      });
      if (run?.state.verification !== undefined && !await this.verification.current(tx, run))
        return { status: 'stale' };
      const b = run?.state.branches.find((branch) => branch.request?.requestId === id);
      const req = b?.request;
      if (
        !run ||
        !b ||
        !req ||
        b.seq !== seq ||
        req.seq !== seq ||
        run.state.branches.some((other) =>
          ['stopped', 'budget', 'uncertain', 'reset-failed'].includes(other.status),
        ) ||
        (action === undefined
          ? b.status !== 'pending-diagnosis'
          : b.status !== 'decision' ||
            Date.now() >= req.expiresAt ||
            !req.allowedActions.includes(action))
      )
        return { status: 'stale' };
      delete b.request;
      b.seq++;
      const diagnosis = b.attempts.at(-1)?.diagnosis;
      if (diagnosis) {
        if (action === 'retry' && b.retries < run.state.budgets.maxRetries) {
          b.retries++;
          diagnosis.classification = 'recover';
          b.status = 'ready';
          run.active = true;
        } else {
          diagnosis.classification = classifications.find((c) => c === action) ?? 'unresolved';
          b.status = 'failed';
        }
        await this.events.append(tx, run, b, 'diagnosed');
        await tx.save(run);
        const terminal = run.state.branches.every((branch) =>
          ['passed', 'failed'].includes(branch.status),
        );
        return { status: 'accepted', cleanup: terminal ? run.id : undefined };
      }
      if (action === 'unresolved' && b.page && run.state.revision) {
        b.status = 'manual';
        requestHuman(run.state, b, req.purpose);
      } else if (action === 'unresolved') b.status = 'pending-diagnosis';
      else {
        if (action) b.decision = { action, state: req.pageData.state, expiresAt: req.expiresAt };
        b.status = 'ready';
        run.active = true;
      }
      if (b.status === 'pending-diagnosis') b.request = { ...req, seq: b.seq };
      await this.events.append(tx, run, b, action === undefined ? 'reclaimed' : 'answered');
      await tx.save(run);
      return { status: 'accepted' };
    });
    if (outcome.cleanup) await this.setup?.cleanup(outcome.cleanup);
    return { status: outcome.status };
  }

  async expire() {
    // The locked branch transition is the durable notification claim across replicas.
    const due = await this.db.manager.find(QaRun, {
      select: { id: true },
      where: {
        state: Raw(
          (alias) =>
            'jsonb_path_exists(' +
            alias +
            ", '$.branches[*] ? (@.status == \"decision\" && @.request.expiresAt <= $now)', jsonb_build_object('now', CAST(:now AS bigint)))",
          { now: Date.now() },
        ),
      },
    });
    for (const { id } of due) {
      const alert = await this.db.transaction(async (tx) => {
        const run = await tx.findOne(QaRun, { where: { id }, lock: { mode: 'pessimistic_write' } });
        if (!run || (run.state.verification !== undefined && !await this.verification.current(tx, run))) return;
        const expired = run.state.branches.filter(
          (b) => b.status === 'decision' && b.request && b.request.expiresAt <= Date.now(),
        );
        if (!expired.length) return;
        for (const b of expired) {
          b.status = 'pending-diagnosis';
          await this.events.append(tx, run, b, 'pending-diagnosis');
        }
        await tx.save(run);
        return { userId: run.userId, projectId: run.projectId, count: expired.length };
      });
      if (!alert) continue;
      const { userId, projectId, count } = alert;
      const project = await this.access.assertProjectAccess(userId, projectId);
      for (let i = 0; i < count; i++)
        await this.push.notifyUser(userId, null, 'status_gate', {
          kind: 'status_gate',
          title: 'QA run waiting',
          body: 'Reconnect your local agent to review the pending step.',
          url:
            '/organizations/' +
            project.organizationId +
            '/projects/' +
            projectId +
            '/workflows?view=live&run=' +
            id,
        });
    }
  }
}

export type ReviewHandoff = ReviewObservation & {
  token: string; userId: string; projectId: string; leaseId: string; decisionId: string;
  fingerprint: string; checkpointBranchId: string; tabId: string; href: string; expiresAt: number;
};

export function currentHandoff(run: QaRun, token: string, userId: string) {
  const { branches, control, revision, environment } = run.state;
  const [branch] = branches;
  const handoff = branch?.reviewHandoff;
  const review = branch?.isolated?.review;
  if (!run.active || branches.length !== 1 || !review || !handoff || !branch.lease ||
      branch.status !== 'stopped' || control?.paused || control?.takeover ||
      handoff.token !== token || run.id !== handoff.runId || run.userId !== userId ||
      handoff.userId !== userId || run.projectId !== handoff.projectId ||
      branch.id !== handoff.branchId || branch.seq !== handoff.seq || branch.stepId !== handoff.stepId ||
      branch.persona !== handoff.persona || branch.lease.id !== handoff.leaseId ||
      branch.lease.tabId !== handoff.tabId || revision?.id !== handoff.revisionId ||
      revision.workflowId !== handoff.workflowId || environment.id !== handoff.environment ||
      environment.deployedBuild !== handoff.build || handoff.decisionId !== review.binding.decisionId ||
      handoff.fingerprint !== review.binding.fingerprint ||
      !(Math.min(handoff.expiresAt, review.expiresAt, branch.lease.until) > Date.now()) ||
      !reviewAttempt(review.binding, { ...handoff, branchId: handoff.checkpointBranchId })) return null;
  return handoff;
}
