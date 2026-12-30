import { isUUID } from 'class-validator';
import { isDeepStrictEqual } from 'node:util';
import { digest, only, requireInput } from '../generation/plan';
import type { ProductIdeas } from '../tasks/product-ideas';
import type { QaEnvironments } from './qa-permissions.module';
import { QaFinding } from './finding.entity';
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
      branch.status !== 'stopped' || branch.reviewReceipt || control?.paused || control?.takeover || control?.queued ||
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

type ReviewResponse = {
  result: ReviewReply['result'] | 'help' | 'pause' | 'skip';
  assisted: boolean;
  note?: string;
  element?: string;
  evidence?: ReviewReply['evidence'];
};
export type ReviewReceipt = {
  handoffDigest: string; evidence: ReviewReply['evidence'];
  id: string; userId: string; at: number; stepId: string; attempt: ReviewReply['attempt'];
  disposition: 'approved' | 'rejected' | 'suggested' | 'pause' | 'skip';
  response: ReviewResponse; assisted: boolean; followUp?: string; blockers: string[];
};

// Private capability for a disposable launcher. Authorization reads the current
// masked references and capture permissions independently of the submitted draft.
export function createReviewResponder(db: DataSource, environments: Pick<QaEnvironments, 'resolve'>, scope: {
  projectId: string; userId: string; runId: string; ideas?: ProductIdeas; map?: string;
  authorize: (handoff: ReviewHandoff) => Promise<{
    expiresAt: number; evidence?: ReviewReply['evidence']; elements?: string[]; machineBlockers?: string[];
  }>;
}) {
  const { projectId, userId, runId } = scope;
  return async (handoff: ReviewHandoff, response: ReviewResponse) => {
    const h = structuredClone(handoff);
    const answer = structuredClone(response);
    only(answer, ['result', 'assisted', 'note', 'element', 'evidence']);
    const { result, note, element, evidence } = answer;
    requireInput(typeof answer.assisted === 'boolean' && h.runId === runId &&
      h.userId === userId && h.projectId === projectId);
    if (result === 'change' || result === 'issue') {
      requireInput(typeof note === 'string' && note.trim() && note.length <= 1500 &&
        !/[:][/][/]|@|bearer\s|(?:authorization|cookie|senha|password|secret|token|api[_ -]?key)\s*["']?\s*[:=]|(?:sk-|ghp_|eyJ)[\w.-]{12,}|[a-z\d_+-]{40,}/i.test(note));
    } else requireInput(note === undefined);
    if (result !== 'issue') requireInput(element === undefined && evidence === undefined);
    return db.transaction(async tx => {
      const run = await tx.findOneOrFail(QaRun, {
        where: { id: runId, projectId, userId }, lock: { mode: 'pessimistic_write' },
      });
      const [branch] = run.state.branches;
      const prior = branch?.reviewReceipt;
      // Cleanup revokes the tab capability. Only a read of the exact committed reply survives.
      if (prior) requireInput(prior.userId === userId && prior.handoffDigest === digest(h) &&
        isDeepStrictEqual(prior.response, answer));
      else requireInput(isDeepStrictEqual(branch?.reviewHandoff, h) &&
        branch.reviewStarted && currentHandoff(run, h.token, userId));
      const live = await environments.resolve(projectId, userId, h.environment);
      const origin = new URL(h.href).origin;
      requireInput([live, run.state.environment].every(env => env.kind === 'test' && env.projectId === projectId &&
        env.id === h.environment && env.deployedBuild === h.build && env.origins.includes(origin) &&
        env.grants.some(g => g.workflowId === h.workflowId && g.accountId === h.persona &&
          g.origin === origin && g.operations.includes('navigate'))));
      if (prior) return prior;
      const binding = branch.isolated!.review!.binding;
      const grant = await scope.authorize(structuredClone(h));
      requireInput(grant.expiresAt > Date.now() && currentHandoff(run, h.token, userId));
      if (result === 'help') {
        requireInput(answer.assisted);
        branch.reviewAssisted = true;
        await tx.save(run);
        return;
      }
      requireInput(result === 'pause' || result === 'skip' || binding.answers.includes(result));
      if (element !== undefined || evidence !== undefined) requireInput(run.state.evidencePolicy?.mode !== 'off');
      if (element !== undefined) requireInput(typeof element === 'string' &&
        /^(button|a|input|select|textarea|label|img|heading|section|p|div):[1-9]\d{0,4}$/.test(element) &&
        grant.elements?.includes(element));
      if (evidence !== undefined) {
        only(evidence, ['before', 'after']);
        for (const key of ['before', 'after'] as const) {
          if (key in evidence) requireInput(binding.evidence.includes(key) &&
            isUUID(evidence[key]) && evidence[key] === grant.evidence?.[key]);
        }
      }
      const attempt = reviewAttempt(binding, { ...h, branchId: h.checkpointBranchId })!;
      const blockers = [...(grant.machineBlockers ?? ['machine-unverified'])];
      if (result !== 'confirmed') blockers.push(result === 'issue' ? 'change-required' : 'human-review');
      const required: ReviewReply['evidence'] = {};
      for (const key of binding.evidence) {
        const ref = grant.evidence?.[key];
        if (run.state.evidencePolicy?.mode !== 'off' && isUUID(ref)) required[key] = ref;
      }
      if (binding.evidence.some(key => !required[key] ||
          (result === 'issue' && !evidence?.[key]))) blockers.push('missing-evidence');
      const receipt: ReviewReceipt = {
        handoffDigest: digest(h), evidence: result === 'confirmed' ? required : {},
        id: randomUUID(), userId, at: Date.now(), stepId: h.stepId, attempt,
        disposition: result === 'confirmed' ? 'approved' : result === 'change' ? 'suggested' :
          result === 'issue' ? 'rejected' : result,
        response: answer, assisted: !!branch.reviewAssisted || answer.assisted, blockers,
      };
      if (result === 'issue') {
        receipt.followUp = randomUUID();
        await tx.insert(QaFinding, { findingId: receipt.followUp, runId, status: 'deferred',
          audit: { userId, projectId, branchId: branch.id, decision: 'defer', routingReason: 'human-review' } });
      } else if (result === 'change') {
        requireInput(scope.ideas && scope.map);
        receipt.followUp = randomUUID();
        await scope.ideas.saveReview(tx, projectId, scope.map, userId, {
          id: receipt.followUp, note: note!, runId, decisionId: h.decisionId, screen: h.stepId, role: h.persona,
        });
      }
      requireInput(grant.expiresAt > Date.now() && currentHandoff(run, h.token, userId));
      branch.reviewReceipt = receipt;
      await tx.save(run);
      return receipt;
    });
  };
}
