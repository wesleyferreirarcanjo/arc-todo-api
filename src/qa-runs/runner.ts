import { verificationEnabled } from '../qa-runs/verification-enabled';
import { VerificationPolicy } from './verification-policy';
import { executeShadow, ShadowScope } from './shadow';
import { effectivePolicy, projectPolicy } from './evidence-policy';
import { expand, viewportProgress } from './viewport-plan';
import { judge } from './clef';
import {
  classifications,
  comparisonFor,
  recordVerdict,
  diagnose,
  safeRead,
  equivalent,
} from './diagnosis';
import { Candidate, learn, readiness, validatedAction } from './learn';
import { exportSpec } from './export-spec';
import { Exceptions } from './exceptions';
import { Command, View, Viewers, held, activeBranch, change, parkVerification } from './control';
import { requestDecision } from './decisions';
import { Events, safeLocalErrors } from './events';
import { allowsEffects, approveCapture, localEvidence } from './local-evidence';
import { QaSetup, type ReviewStart } from './setup';
import { prepareHandoff } from './review-handoff';
import type { MessagePort } from 'node:worker_threads';
import {
  HttpException,
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { isUUID } from 'class-validator';
import { DataSource, EntityManager } from 'typeorm';
import { ProjectAccessService } from '../projects/project-access.service';
import { QaEnvironment } from './environment.entity';
import { QaPolicy, QaIntent } from './policy';
import { QaCredentials } from './credentials';
import { QaEnvironments } from './qa-permissions.module';
import { QaRun } from './qa-run.entity';
import { linkRuns, writeRunProof } from '../goals/goal-links.service';

import { WorkflowRevisions } from '../workflows/revisions';
import { buildRuns, Authorization, Branch, LocalTarget, Observation, RunState, Start, current, ready, ref, validate } from './run-state';
export type { Authorization, LocalTarget, Observation, RunState, Start } from './run-state';

@Injectable()
export class Runner {
  constructor(
    private db: DataSource,
    private access: ProjectAccessService,
    private revisions: WorkflowRevisions,
    private environments: QaEnvironments,
    private policy: QaPolicy,
    private credentials: QaCredentials,
    private setup: QaSetup,
    private events: Events,
    private verification: VerificationPolicy,
  ) {}

  // Only the isolated launcher supplies a dedicated tab port. No HTTP or scheduled entry point.
  prepareReview(start: ReviewStart, port: MessagePort) {
    return prepareHandoff(this.db, this.setup, this.environments, { ...start }, port);
  }

  private viewers = new Viewers();
  async shadow(projectId: string, userId: string, taskId: string, scope: ShadowScope) {
    const input = await this.verification.shadowPlan(projectId, userId, taskId, scope);
    return executeShadow(input, ids => this.revisions.resolve(projectId, userId, ids));
  }
  readonly exceptions = new Exceptions(
    this.db, this.access, this.environments, this.events, this.setup, this.viewers,
    ready, (tx, run) => this.persist(tx, run), this.verification,
  );

  async live(projectId: string, userId: string, id: string, leaseId?: string) {
    await this.access.assertProjectAccess(userId, projectId);
    return this.db.transaction(async (tx) => {
      const run = await this.load(tx, id, { projectId });
      const { state } = run;
      const b = activeBranch(state),
        c = state.control,
        owner = userId === run.userId,
        lease = held(c);
      const stopped = state.branches.some((x) => x.status === 'stopped');
      if (!stopped) this.viewers.watch(id);
      const v = stopped ? undefined : this.viewers.get(id, b);
      if (!stopped && owner && lease && lease.id === leaseId) {
        lease.until = Date.now() + 10000;
        await tx.save(run);
      }
      const step = current(b, state);
      const ch = b.challenge;
      return {
        owner,
        lastSeq: state.lastSeq ?? 0,
        branchId: b.id,
        frame: v?.frame,
        mode: stopped
          ? 'stopped'
          : lease
            ? 'takeover'
            : c?.paused
              ? b.lease
                ? 'pausing'
                : 'paused'
              : 'running',
        ...(owner && {
          instruction: c?.instruction,
          action: step.action,
          target: step.target,
          challenge:
            ch && !ch.approval
              ? { id: ch.id, target: ch.intent.target, consequence: ch.intent.consequence }
              : undefined,
        }),
      };
    });
  }
  async publish(id: string, view: View) {
    if (!ref(view.tabId) || !ref(view.worker)) throw new BadRequestException();
    return this.db.transaction(async (tx) => {
      const run = await this.load(tx, id, {});
      const b = run.state.branches.find((branch) => branch.id === view.branchId);
      if (
        !b ||
        run.state.options.browser !== 'remote' ||
        run.state.environment.kind !== 'test' ||
        b.attempts.slice().reverse().find((a) => a.worker !== 'human')?.worker !== view.worker ||
        b.status === 'stopped'
      )
        return false;
      const watched = this.viewers.publish(id + ':' + b.id, view);
      return (b === activeBranch(run.state) && this.viewers.publish(id, view)) || watched;
    });
  }
  async control(projectId: string, userId: string, id: string, input: Command) {
    await this.access.assertProjectAccess(userId, projectId);
    const result = await this.db.transaction(async (tx) => {
      const run = await this.load(tx, id, { projectId });
      if (!input || run.userId !== userId) return { status: 'denied' };
      const b = activeBranch(run.state);
      if (b.isolated?.review && ['stop', 'pause', 'take'].includes(input.command)) {
        if (!isUUID(input.commandId) || input.expectedSeq !== (run.state.lastSeq ?? 0)) return { status: 'stale' };
        await this.cancel(tx, run);
        return { status: 'accepted', cancel: true };
      }
      const verdict = change(run, b, input, this.viewers.get(id, b), () => {
        const ch = b.challenge!;
        ch.approval = this.policy.approve(
          userId,
          this.context(run, b, ch.page.tabId, run.state.environment),
          ch.intent,
          ch.page,
        );
      });
      if (verdict.status !== 'accepted') return verdict;
      if ('cancel' in verdict && verdict.cancel) await this.cancel(tx, run);
      else {
        await this.events.append(tx, run, b, input.command);
        await this.persist(tx, run);
      }
      return verdict;
    });
    if ('cancel' in result && result.cancel) await this.setup?.cleanup(id);
    return result;
  }

  async start(request: Start, requestId: string, replay?: Candidate,
    scheduled?: {
      tx: EntityManager;
      check: (environment: QaEnvironment, revisions: RunState['revision'][]) => Promise<void>;
    },
  ): Promise<string[]> {
    if (!verificationEnabled && request.verification !== undefined) throw new BadRequestException();
    if (!scheduled && typeof requestId === 'string' && requestId.startsWith('schedule:'))
      throw new BadRequestException('Reserved request ID');
    const {
      userId,
      projectId,
      revisionRefs,
      goal,
      environmentRef,
      personas,
      strategy,
      mode,
      supervision = 'supervised',
      browser = 'remote',
      clef = false,
      sourceBinding,
    } = request;
    await this.access.assertProjectAccess(userId, projectId);
    const limits = validate(request, requestId);
    const options = { strategy, mode, supervision, browser, clef, sourceBinding };
    const fingerprint = createHash('sha256')
      .update(
        JSON.stringify([revisionRefs, goal, environmentRef, personas, options, limits, replay?.id, ...(request.verification === undefined ? [] : [request.verification]), ...(request.viewportPlan === undefined ? [] : [request.viewportPlan])]),
      )
      .digest('hex');
    const enqueue = async (tx: EntityManager) => {
      const where = { projectId, userId, requestId };
      await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [JSON.stringify(where)]);
      const existing = await tx.find(QaRun, { where, order: { position: 'ASC' } });
      if (existing.length) {
        if (existing[0].fingerprint !== fingerprint)
          throw new ConflictException('Request ID already used');
        return existing.map((run) => run.id);
      }
      const environment = await this.environments.resolve(projectId, userId, environmentRef);
      if (environment.projectId !== projectId || !environment.deployedBuild)
        throw new BadRequestException('Missing deployed build');
      const selected = revisionRefs
        ? await this.revisions.resolve(projectId, userId, revisionRefs)
        : [null];
      if (!selected.length) throw new BadRequestException('No workflows selected');
      if (environment.id !== environmentRef) throw new BadRequestException('Environment changed');
      if (scheduled) await scheduled.check(environment, selected);
      if (request.viewportPlan !== undefined && (browser !== 'remote' || environment.kind !== 'test'))
        throw new BadRequestException('Viewport runs require a remote test environment');
      const runs = buildRuns(where, selected, environment, options, limits, fingerprint, personas, goal, replay, request.viewportPlan);
      if (request.verification !== undefined) {
        if (runs.length !== 1 || scheduled) throw new BadRequestException('Select one pilot revision');
        const [run] = runs;
        if (!request.verification) throw new BadRequestException('Missing verification capabilities');
        const { taskId, epoch, version, eligibility } = request.verification;
        run.state.verification = { taskId, epoch, version, eligibility };
        if (!await this.verification.current(tx, run, true)) throw new ConflictException('Stale verification');
        const [pending] = await tx.query(
          "SELECT id FROM qa_runs WHERE project_id=$1 AND state->'verification'->>'taskId'=$2 " +
          "AND (active OR EXISTS (SELECT FROM jsonb_array_elements(state->'branches') b " +
          "WHERE b->>'status' IN ('uncertain','manual','decision','pending-diagnosis','ai'))) LIMIT 1",
          [projectId, request.verification.taskId]);
        if (pending) throw new ConflictException('Reconcile the previous verification first');
      }
      const evidencePolicy = await projectPolicy(tx, projectId);
      for (const run of runs) run.state.evidencePolicy = evidencePolicy;
      await tx.insert(QaRun, runs);
      for (const run of runs) {
        await this.events?.append(tx, run, run.state.branches[0], 'started');
        if (this.events) await tx.save(run);
      }
      return runs.map((run) => run.id);
    };
    return scheduled ? enqueue(scheduled.tx) : this.db.transaction(enqueue);
  }

  private async persist(tx: EntityManager, run: QaRun) {
    for (const b of run.state.branches) recordVerdict(b, run.state.revision?.draft.expectedFailure);
    run.active =
      run.state.branches.some((b) => ['ready', 'reset', 'leased'].includes(b.status)) &&
      !run.state.branches.some((b) =>
        ['budget', 'stopped'].includes(b.status),
      );
    if (!run.active) {
      this.policy.invalidate(run.id);
      this.credentials.revoke(run.id);
    }
    await tx.save(run);
    await writeRunProof(tx, run);
  }

  /** Links new runs to the goal they were started for. Returns why that failed, if it did. */
  attachGoal(projectId: string, runIds: string[], goalId: unknown, lineId: unknown) {
    return linkRuns(this.db, projectId, runIds, goalId, lineId);
  }

  private async load(tx: EntityManager, id: string, scope: Partial<QaRun>) {
    if (!isUUID(id)) throw new BadRequestException();
    const row = await tx.findOne(QaRun, {
      where: { id, ...scope },
      lock: { mode: 'pessimistic_write' },
    });
    if (!row) throw new NotFoundException();
    if (row.state.verification !== undefined && !await this.verification.current(tx, row))
      throw new ConflictException('Stale verification');
    return row;
  }

  async verifyLease(id: string, body: Authorization) {
    return this.db.transaction(async tx => {
      const run = await this.load(tx, id, {});
      const b = run.state.branches.find(branch => branch.id === body.branchId);
      return !!run.state.verification && run.active && !!b?.lease && b.seq === body.expectedSeq &&
        b.lease.id === body.leaseId && b.lease.worker === body.worker && b.lease.until > Date.now();
    });
  }

  async claim(worker: string, capabilities: string[], localUser?: string, target?: LocalTarget) {
    const browser = localUser ? 'local' : 'remote';
    if (
      localUser &&
      (!target ||
        !ref(target.workflowId) ||
        !Number.isSafeInteger(target.revision) ||
        target.revision < 1 ||
        !Number.isSafeInteger(target.stepIndex) ||
        target.stepIndex < 0)
    )
      throw new BadRequestException('Invalid local workflow target');
    if (!ref(worker) || !Array.isArray(capabilities) || !capabilities.includes(browser))
      throw new BadRequestException('Invalid worker');
    const lease = await this.db.transaction(async (tx) => {
      // ponytail: serialize a small active queue. Use indexed capacity slots for large worker pools.
      const runs = await tx.find(QaRun, {
        where: { active: true, ...(localUser && { userId: localUser }) },
        lock: { mode: 'pessimistic_write' },
        order: { createdAt: 'ASC', position: 'ASC', id: 'ASC' },
      });
      const now = Date.now();
      if (
        runs.some(
          (run) =>
            !run.state.branches.some(b => b.isolated?.review) && run.state.options.browser === browser &&
            run.state.branches.some((b) => b.lease?.worker === worker && b.lease.until > now),
        )
      )
        return null;
      for (const run of runs) {
        const { state } = run;
        const { options, budgets, branches, revision, environment } = state;
        if (branches.some(b => b.isolated?.review)) continue;
        if (options.browser !== browser || (state.viewportPlan && !capabilities.includes('viewports'))) continue;
        if (state.verification !== undefined) {
          if (!verificationEnabled || !capabilities.includes('verification-v1')) continue;
          if (!await this.verification.current(tx, run)) {
            if (parkVerification(run)) await tx.save(run);
            continue;
          }
        }
        const control = state.control;
        const queued = control?.queued;
        if (!branches.some((b) => b.lease)) {
          if (control?.paused && (!queued?.manual || !held(control))) continue;
          if (queued && !capabilities.includes('tab:' + queued.tabId)) continue;
        }
        const branch = branches.find((b) => b.lease) ?? branches.find(
          (b) => ['reset', 'ready'].includes(b.status) &&
            (!b.resume || capabilities.includes('tab:' + b.resume.tabId)),
        );
        if (!branch) continue;
        if (state.viewportPlan?.requiresReset && branch.status === 'reset' &&
          branches.some(b => ['manual', 'decision', 'ai', 'pending-diagnosis'].includes(b.status)))
          continue;
        if (
          localUser &&
          target &&
          (!revision ||
            (target.runId !== undefined && target.runId !== run.id) ||
            revision.workflowId !== target.workflowId ||
            revision.revision !== target.revision ||
            revision.draft.steps[target.stepIndex]?.id !== branch.stepId ||
            (branch.attempts.length && branch.attempts[0].worker !== worker))
        )
          continue;
        const deadline = run.createdAt.getTime() + budgets.timeoutMs;
        if (branch.lease) {
          if (branch.lease.until > now) continue;
          const attempt = branch.attempts.at(-1)!;
          const step = current(branch, state);
          const retryable = !branch.lease.writePermitted && !branch.lease.manual && !branch.challenge && !branch.decision &&
            !step.requiresAi && safeRead(attempt.action, step.sideEffects);
          branch.status = retryable
            ? now < deadline && branch.retries++ < budgets.maxRetries ? 'ready' : 'failed'
            : 'uncertain';
          attempt.result = 'expired';
          delete branch.lease;
          delete branch.challenge;
          branch.seq++;
          await this.events?.append(tx, run, branch, 'expired');
          await this.persist(tx, run);
          continue;
        }
        if (
          now >= deadline ||
          branches.reduce(
            (n, b) =>
              n + b.attempts.filter((a) => a.action !== 'reset' && a.result !== 'decision').length,
            0,
          ) >= budgets.maxSteps ||
          state.cost > budgets.maxCost
        ) {
          branch.status = 'budget';
          await this.events?.append(tx, run, branch, 'budget');
          await this.persist(tx, run);
          continue;
        }
        if (
          !['ready', 'reset'].includes(branch.status) ||
          (branch.status === 'reset' && capabilities.includes('resume-only')) ||
          !capabilities.includes(options.mode)
        )
          continue;
        try {
          await this.access.assertProjectAccess(run.userId, run.projectId);
          if (run.requestId?.startsWith('schedule:')) {
            await this.access.assertAdmin(run.userId);
            const live = await this.environments.resolve(run.projectId, run.userId, environment.id);
            if (live.kind !== 'test' || live.origins[0] !== environment.origins[0] ||
                live.deployedBuild !== environment.deployedBuild) {
              branch.status = 'stopped';
              await this.events?.append(tx, run, branch, 'environment-changed');
              await this.persist(tx, run);
              continue;
            }
          }
        } catch (error) {
          if (!(error instanceof HttpException) || ![403, 404].includes(error.getStatus()))
            throw error;
          branch.status = 'stopped';
          await this.events?.append(tx, run, branch, 'stopped');
          await this.persist(tx, run);
          continue;
        }
        const step =
          branch.status === 'reset' ? { id: 'reset', action: 'reset' } : current(branch, state);
        const lease = { worker, id: randomUUID(), until: Math.min(deadline, now + 60000) };
        branch.lease = {
          ...lease,
          manual: queued?.manual,
          tabId: branch.resume?.tabId ?? queued?.tabId,
          observed: branch.resume?.state ?? queued?.state,
        };
        delete branch.resume;
        if (control) delete control.queued;
        branch.status = 'leased';
        branch.attempts.push({
          stepId: step.id,
          action: step.action,
          worker,
          at: now,
          seq: ++branch.seq,
        });
        await this.persist(tx, run);
        return {
          runId: run.id,
          ...(state.verification && { verification: true }),
          projectId: run.projectId,
          branchId: branch.id,
          seq: branch.seq,
          viewport: branch.viewport,
          discover: state.viewportPlan?.discover,
          leaseId: lease.id,
          manual: queued?.manual,
          observed: branch.lease.observed,
          until: lease.until,
          step,
          ...(!localUser && {
            reviewedSteps: revision?.draft.steps.map(({ id, action, target, outcome, sideEffects }) => ({
              id, action, target, outcome: { expected: outcome?.expected ?? [] }, sideEffects,
            })),
          }),
          replayAction:
            step.action === 'reset'
              ? undefined
              : state.replay?.path.find((p) => p.stepId === step.id)?.recipe,
          decision: branch.decision,
          persona: branch.persona,
          ...options,
          workflowId: revision?.workflowId,
          environment: {
            id: environment.id,
            projectId: environment.projectId,
            kind: environment.kind,
            deployedBuild: environment.deployedBuild,
            origins: environment.origins,
          },
          setupRef: revision?.draft.setupRef,
          fixtureHandles: branch.fixtureHandles,
          revisionId: revision?.id,
          remainingCost: budgets.maxCost - state.cost,
          edges: revision?.draft.edges.filter((e) => e.from === step.id),
        };
      }
      return null;
    });
    if (
      lease?.step.action === 'reset' &&
      lease.setupRef &&
      !['none', 'fresh', 'guest'].includes(lease.setupRef)
    ) {
      try {
        lease.fixtureHandles = await this.setup.prepare(
          lease.runId,
          lease.setupRef,
          lease.environment.id,
          lease.branchId,
        );
      } catch {
        await this.advance(
          lease.runId,
          lease.branchId,
          lease.seq,
          { worker, leaseId: lease.leaseId, result: 'failed' },
          localUser,
        );
        return null;
      }
    }
    return lease;
  }

  private context(run: QaRun, branch: Branch, tabId: string, environment: QaEnvironment) {
    return {
      projectId: run.projectId,
      runId: run.id,
      environmentRef: environment.id,
      accountId: branch.persona,
      workflowId: run.state.revision?.workflowId ?? 'goal',
      tabId,
      environment,
      active: run.active,
      ownerId: run.userId,
      ownedRecords: branch.fixtureHandles,
    };
  }

  async authorize(id: string, body: Authorization, localUser?: string) {
    const page = body.observation;
    if (
      !page ||
      !ref(page.tabId) ||
      !ref(page.state) ||
      ![page.target, page.origin, body.consequence].every(
        (v) => typeof v === 'string' && v.length <= 500,
      )
    )
      throw new BadRequestException('Invalid browser observation');
    return this.db.transaction(async (tx) => {
      const run = await this.load(tx, id, localUser ? { userId: localUser } : {});
      if (run.state.branches.some(b => b.isolated?.review)) throw new ConflictException('Isolated review');
      const branch = run.state.branches.find((b) => b.id === body.branchId);
      if (
        !run.active ||
        run.state.options.browser !== (localUser ? 'local' : 'remote') ||
        !branch?.lease ||
        branch.lease.id !== body.leaseId ||
        branch.lease.worker !== body.worker ||
        branch.seq !== body.expectedSeq ||
        branch.lease.until <= Date.now()
      )
        throw new ConflictException('Stale lease');
      await this.access.assertProjectAccess(run.userId, run.projectId);
      if (run.requestId?.startsWith('schedule:')) await this.access.assertAdmin(run.userId);
      if (
        branch.lease.refused ||
        (branch.lease.tabId && branch.lease.tabId !== page.tabId) ||
        (branch.lease.manual && !held(run.state.control)) ||
        (branch.lease.observed && branch.lease.observed !== page.state)
      )
        return { decision: 'deny' };
      delete branch.lease.observed;
      const step = current(branch, run.state);
      if (
        branch.attempts.at(-1)?.action !== 'reset' &&
        step.requiresAi &&
        (!branch.decision ||
          branch.decision.state !== page.state ||
          branch.decision.expiresAt <= Date.now() ||
          branch.decision.action !== step.action)
      )
        return { decision: 'deny' };
      const env = await this.environments.resolve(
        run.projectId,
        run.userId,
        run.state.environment.id,
      );
      const ctx = this.context(run, branch, page.tabId, env);
      const intent: QaIntent = {
        projectId: ctx.projectId,
        runId: id,
        workflowId: ctx.workflowId,
        environmentRef: env.id,
        accountId: ctx.accountId,
        tabId: page.tabId,
        origin: page.origin,
        target: page.target,
        operation: body.operation,
        consequence: body.consequence,
      };
      const pinned = run.state.environment;
      const decision =
        env.deployedBuild !== pinned.deployedBuild ||
        env.kind !== pinned.kind ||
        !pinned.origins.includes(page.origin) ||
        (localUser && branch.attempts.at(-1)?.action !== 'reset' && step.sideEffects?.length &&
          !allowsEffects(run, branch, env, page.origin, step.sideEffects)) ||
        branch.lease.until <= Date.now()
          ? 'deny'
          : this.policy.authorize(ctx, intent, page, branch.challenge?.approval);
      if (
        decision === 'challenge' &&
        (!branch.challenge ||
          Object.entries(intent).some(
            ([key, value]) => branch.challenge?.intent[key as keyof QaIntent] !== value,
          ) ||
          branch.challenge.page.state !== page.state)
      ) {
        const { tabId, origin, target, state, consent, manual } = page;
        branch.challenge = {
          id: randomUUID(),
          intent,
          page: { tabId, origin, target, state, consent, manual },
        };
      } else if (decision !== 'challenge') delete branch.challenge;
      branch.attempts[branch.attempts.length - 1].authorized = decision === 'allow';
      if (run.state.verification && decision === 'allow' && !['navigate', 'redirect'].includes(body.operation))
        branch.lease.writePermitted = true;
      const capture = localUser ? approveCapture(run, branch, env, body, decision) : undefined;
      await this.persist(tx, run);
      if (!capture) return { decision };
      const evidencePolicy = effectivePolicy(await projectPolicy(tx, run.projectId), run.state.evidencePolicy);
      return { decision, ...capture, evidencePolicy };
    });
  }

  async approve(projectId: string, userId: string, id: string, challengeId: string) {
    await this.access.assertProjectAccess(userId, projectId);
    return this.db.transaction(async (tx) => {
      const run = await this.load(tx, id, { projectId, userId });
      const branch = run.state.branches.find((b) => b.challenge?.id === challengeId);
      if (
        !branch?.challenge ||
        !branch.lease ||
        branch.lease.until <= Date.now() ||
        branch.challenge.approval
      )
        throw new ConflictException('Stale approval');
      const { intent, page } = branch.challenge;
      const ctx = this.context(run, branch, page.tabId, run.state.environment);
      branch.challenge.approval = this.policy.approve(userId, ctx, intent, page);
      await this.persist(tx, run);
      return { challengeId };
    });
  }

  async advance(
    runId: string,
    branchId: string,
    expectedSeq: number,
    observation: Observation,
    localUser?: string,
  ) {
    const {
      worker,
      leaseId,
      result,
      evidenceRef: reportedRef,
      fixtureHandles = [],
      nextStepId,
      cost = 0,
      equivalentProofRef,
    } = observation;
    const evidenceRef = localUser ? undefined : reportedRef;
    const page = observation.observation;
    if (
      page !== undefined &&
      (!page ||
        page.result !== result ||
        !ref(page.state) ||
        !Array.isArray(page.errors) ||
        page.errors.length > 50 ||
        !page.errors.every(ref) ||
        (page.maskedFrameRef !== undefined && !ref(page.maskedFrameRef)))
    )
      throw new BadRequestException();
    if (
      ![
        'decision',
        'reset',
        'passed',
        'failed',
        'uncertain',
        'retry',
        'no-progress',
        'changed',
        'equivalent',
      ].includes(result) ||
      !Array.isArray(fixtureHandles) ||
      fixtureHandles.length > 100 ||
      !fixtureHandles.every(ref) ||
      !Number.isSafeInteger(cost) ||
      cost < 0 ||
      cost > 1000000 ||
      [evidenceRef, nextStepId, equivalentProofRef].some(
        (value) => value !== undefined && !ref(value),
      )
    )
      throw new BadRequestException('Invalid observation');
    const outcome = await this.db.transaction(async (tx) => {
      const run = await this.load(tx, runId, localUser ? { userId: localUser } : {});
      if (run.state.branches.some(b => b.isolated?.review)) throw new ConflictException('Isolated review');
      const state = run.state;
      const branch = state.branches.find((b) => b.id === branchId);
      if (
        !run.active ||
        state.options.browser !== (localUser ? 'local' : 'remote') ||
        !branch?.lease ||
        branch.lease.id !== leaseId ||
        branch.lease.worker !== worker ||
        branch.seq !== expectedSeq ||
        branch.lease.until <= Date.now()
      )
        throw new ConflictException('Stale lease');
      const attempt = branch.attempts[branch.attempts.length - 1];
      const localFrame = localUser
        ? localEvidence(run, branch, await this.environments.resolve(run.projectId, localUser, state.environment.id), observation)
        : undefined;
      if (branch.lease.until <= Date.now()) throw new ConflictException('Stale lease');
      if (observation.discovery !== undefined) expand(state, observation.discovery);
      if (page)
        attempt.observation = {
          maskedFrameRef: localUser ? undefined : page.maskedFrameRef,
          state: page.state,
          result,
          errors: localUser ? safeLocalErrors(page.errors) : page.errors,
        };
      const writePermitted = branch.lease.writePermitted;
      Object.assign(attempt, { result, cost, evidenceRef, equivalentProofRef, nextStepId });
      delete branch.lease;
      delete branch.challenge;
      branch.seq++;
      state.cost += cost;
      const step = current(branch, state);
      if (page?.comparison && step.action !== 'goal' && attempt.action !== 'reset')
        attempt.comparison = comparisonFor(
          page.comparison, step, state.revision?.draft.expectedFailure, observation.evidence?.geometry,
        );
      const evidence =
        !localUser && state.environment.kind === 'test' ? observation.evidence : undefined;
      if (
        state.options.clef &&
        'includeInClef' in step &&
        step.includeInClef &&
        attempt.action !== 'reset' &&
        ['passed', 'failed', 'changed'].includes(result)
      ) {
        const screen = state.revision?.draft.screens.find((s) => s.id === step.screenId);
        const reference =
          screen?.maskedImageRef && evidence?.after
            ? await this.events.reference(tx, run, screen.maskedImageRef)
            : undefined;
        attempt.evaluation = await judge(
          evidence?.after,
          evidence?.resultState,
          screen,
          step,
          reference,
          this.db,
        );
      }
      if (
        !localUser &&
        state.options.mode === 'assisted' &&
        result === 'passed' &&
        step.action !== 'goal'
      )
        attempt.recipe = validatedAction(step, observation.recipe);
      if (state.replay && result === 'passed' && attempt.action !== 'reset') {
        const index = branch.attempts.filter((a) => a.result === 'passed').length - 1;
        const pinned = state.replay.path[index];
        if (!pinned || pinned.stepId !== step.id || pinned.recipe.nextStepId !== nextStepId)
          throw new ConflictException('Replay path changed.');
      }
      const tabId = localUser ? /^local:.+:(\d+)$/.exec(worker)?.[1] : observation.tabId;
      const observed = localUser ? page?.state ?? 'local' :
        (result === 'passed' || result === 'decision' ? page?.state : undefined) ?? observation.evidence?.resultState ?? observation.evidence?.sourceState;
      branch.page = ref(tabId) && ref(observed) ? { tabId, state: observed } : undefined;
      const accepted = branch.decision;
      delete branch.decision;
      // Local clients cannot supply their own proof handle. Only accept the stored terminal frame.
      const terminalProof = localFrame && step.action === 'pass' && attempt.action === 'pass' &&
        result === 'passed' && !page?.errors.length
        ? await this.events.stagePair(tx, run, localFrame, result) : undefined;
      if (result === 'decision') {
        if (
          !page ||
          attempt.action === 'reset' ||
          !step.requiresAi ||
          state.options.mode !== 'assisted' ||
          attempt.authorized
        )
          throw new BadRequestException();
        branch.request = requestDecision(
          run.id,
          branch.id,
          branch.seq,
          state.control?.instruction || step.target || step.id,
          evidenceRef ? [evidenceRef] : [],
          step.action,
          page.state,
          page.roles,
        );
        branch.status = 'decision';
      } else if (
        attempt.action !== 'reset' &&
        step.requiresAi &&
        ['passed', 'equivalent'].includes(result) &&
        (!accepted || !attempt.authorized)
      )
        branch.status = 'uncertain';
      else if (
        attempt.action !== 'reset' &&
        step.sideEffects?.length &&
        !attempt.authorized &&
        ['passed', 'equivalent'].includes(result)
      )
        branch.status = 'uncertain';
      else if (result === 'uncertain') branch.status = 'uncertain';
      else if (state.cost > state.budgets.maxCost) branch.status = 'budget';
      else if (attempt.action === 'reset') {
        if (
          result !== 'reset' ||
          JSON.stringify(fixtureHandles) !== JSON.stringify(branch.fixtureHandles)
        )
          branch.status = 'reset-failed';
        else {
          ready(branch, state);
        }
      } else if (result === 'retry' || result === 'no-progress') {
        if (writePermitted || !safeRead(step.action, step.sideEffects)) branch.status = 'uncertain';
        else if (!page?.errors.includes('unstable')) branch.status = 'failed';
        else if (
          (result === 'retry' && ++branch.retries > state.budgets.maxRetries) ||
          (result === 'no-progress' && ++branch.stalled >= state.budgets.maxNoProgress)
        )
          branch.status = 'failed';
        else ready(branch, state);
      } else if (
        step.action === 'fail' ||
        result !== 'passed' ||
        !!page?.errors.length ||
        (attempt.evaluation && attempt.evaluation.band !== 'low')
      ) {
        branch.status = 'failed';
      } else if (step.action === 'pass' || step.action === 'goal') {
        if (terminalProof?.after) attempt.evidenceRef = terminalProof.after;
        branch.status = attempt.evidenceRef ? 'passed' : 'failed';
      } else {
        const edges = state.revision!.draft.edges.filter((e) => e.from === step.id);
        const edge = nextStepId
          ? edges.find((e) => e.to === nextStepId)
          : edges.length === 1
            ? edges[0]
            : null;
        if (!edge) throw new BadRequestException('Expected a pinned next step');
        attempt.nextStepId = edge.to;
        if (
          edge.maxVisits &&
          branch.attempts.filter((a) => a.stepId === step.id && a.nextStepId === edge.to).length >
            edge.maxVisits
        ) {
          branch.status = 'failed';
        } else {
          branch.stepId = edge.to;
          branch.retries = branch.stalled = 0;
          ready(branch, state);
        }
      }
      if (branch.status === 'failed' || branch.status === 'uncertain') {
        const diagnosis = (attempt.diagnosis = diagnose(randomUUID(), {
          result: branch.status === 'uncertain' ? 'uncertain' : result,
          action: attempt.action,
          errors: page?.errors,
          evaluation: attempt.evaluation,
        }));
        // Only propose a new revision. The current run cannot substitute a business target.
        if (
          result === 'changed' &&
          state.options.strategy === 'adaptive' &&
          evidence?.after &&
          state.revision &&
          equivalentProofRef &&
          observation.technicalProof &&
          equivalent(state.revision.id, observation.technicalProof)
        ) {
          diagnosis.technicalFix = {
            baseRevisionId: state.revision.id,
            proofRef: equivalentProofRef,
            selectorHash: observation.technicalProof.after.selectorHash,
          };
        }
        if (
          branch.status === 'failed' &&
          state.options.mode === 'assisted' &&
          diagnosis.classification === 'unresolved' &&
          evidence?.resultState &&
          /^[a-f0-9]{64}$/.test(evidence.resultState)
        ) {
          const request = (branch.request = requestDecision(
            run.id,
            branch.id,
            branch.seq,
            'Diagnose ' + step.id + ' (' + diagnosis.reason + ')',
            [],
            'product',
            evidence.resultState,
          ));
          request.allowedActions = [...classifications];
          if (
            !writePermitted && diagnosis.reason === 'unstable' &&
            safeRead(step.action, step.sideEffects) &&
            branch.retries < state.budgets.maxRetries
          )
            request.allowedActions.push('retry');
          branch.status = 'decision';
        }
      }
      recordVerdict(branch, state.revision?.draft.expectedFailure);
      const stored = await this.events?.append(tx, run, branch, result, localFrame ?? evidence, terminalProof);
      await this.persist(tx, run);
      return {
        seq: branch.seq,
        status: branch.status,
        evidence: localUser ? stored : undefined,
        terminal:
          !run.active &&
          !state.branches.some((b) =>
            ['manual', 'ai', 'decision', 'pending-diagnosis'].includes(b.status),
          ),
      };
    });
    if (outcome.terminal) await this.setup?.cleanup(runId);
    return { seq: outcome.seq, status: outcome.status, evidence: outcome.evidence };
  }

  async offline(
    projectId: string,
    userId: string,
    id: string,
    branchId?: string,
    save = false,
    actions?: unknown,
  ) {
    await this.access.assertProjectAccess(userId, projectId);
    return this.db.transaction(async (tx) => {
      const run = await this.load(tx, id, { projectId, userId });
      const { state } = run;
      const branch = state.branches.find((b) => b.id === branchId);
      if ((branchId !== undefined || save) && !branch) throw new NotFoundException();
      if (save && branch) {
        const result = learn(state, branch, actions);
        if (actions !== undefined && !result.candidate)
          throw new BadRequestException(result.blockers[0]);
        if (result.candidate) branch.candidate = result.candidate;
      }
      let changed = save;
      for (const b of state.branches) {
        const c = b.candidate;
        if (!c?.replayRunId || c.verifiedRunId === c.replayRunId) continue;
        const replay = await tx.findOneBy(QaRun, { id: c.replayRunId, projectId, userId });
        if (replay?.state.replay?.id === c.id && replay.state.branches[0].status === 'passed') {
          c.verifiedRunId = c.replayRunId;
          changed = true;
        }
      }
      if (changed) await tx.save(run);
      const summary = readiness(state);
      return {
        summary,
        candidate: branch?.candidate,
        persona: branch?.persona,
        verification: state.verification,
        environmentRef: state.environment.id,
        budgets: state.budgets,
      };
    });
  }

  async replay(
    projectId: string,
    userId: string,
    id: string,
    branchId: string,
    requestId: string,
    clef = false,
  ) {
    const { candidate, persona, environmentRef, budgets, verification } = await this.offline(
      projectId,
      userId,
      id,
      branchId,
    );
    if (!candidate || !persona) throw new ConflictException('Learn this path first.');
    const runIds = await this.start(
      {
        projectId,
        userId,
        revisionRefs: [candidate.revisionId],
        verification,
        environmentRef,
        personas: [persona],
        budgets,
        mode: 'offline',
        strategy: 'strict',
        supervision: 'autonomous',
        clef,
      },
      requestId,
      candidate,
    );
    await this.db.transaction(async (tx) => {
      const run = await this.load(tx, id, { projectId, userId });
      const saved = run.state.branches.find((b) => b.id === branchId)?.candidate;
      if (saved?.id !== candidate.id) throw new ConflictException();
      saved.replayRunId = runIds[0];
      delete saved.verifiedRunId;
      await tx.save(run);
    });
    return { runIds };
  }

  async export(projectId: string, userId: string, id: string, branchId: string) {
    const { candidate, summary } = await this.offline(projectId, userId, id, branchId);
    if (!candidate)
      throw new ConflictException(
        summary.branches.find((b) => b.branchId === branchId)?.blockers[0] ??
          'Learn this path first.',
      );
    return exportSpec(candidate);
  }

  async progress(projectId: string, userId: string, id: string) {
    await this.access.assertProjectAccess(userId, projectId);
    return this.db.transaction(async (tx) => {
      const { state } = await this.load(tx, id, { projectId, userId });
      return {
        runId: id,
        ...state.options,
        environmentRef: state.environment.id,
        deployedBuild: state.environment.deployedBuild,
        requiresAi: state.requiresAi,
        revisionId: state.revision?.id,
        cost: state.cost,
        viewportPlan: viewportProgress(state),
        branches: state.branches.map(
          ({ id, persona, status, seq, stepId, attempts, approvals, challenge, verdict, viewport }) => ({
            viewport,
            id,
            persona,
            status,
            seq,
            stepId,
            attempts,
            verdict,
            approvals,
            challenge: challenge && {
              id: challenge.id,
              intent: challenge.intent,
              approved: !!challenge.approval,
            },
          }),
        ),
      };
    });
  }

  async checkpoint(projectId: string, userId: string, id: string, branchId: string, seq: number) {
    await this.access.assertProjectAccess(userId, projectId);
    return this.db.transaction(async (tx) => {
      const run = await this.load(tx, id, { projectId, userId });
      const branch = run.state.branches.find((b) => b.id === branchId);
      if (!branch || branch.status !== 'manual' || branch.seq !== seq || branch.human?.at(-1)?.seq === seq)
        throw new ConflictException();
      branch.approvals.push({ seq, userId, at: Date.now() });
      branch.seq++;
      branch.status =
        current(branch, run.state).requiresAi && run.state.options.mode === 'offline'
          ? 'ai'
          : 'ready';
      await this.persist(tx, run);
      return { seq: branch.seq, status: branch.status };
    });
  }

  async stop(projectId: string, userId: string, id: string) {
    await this.access.assertProjectAccess(userId, projectId);
    await this.db.transaction(async (tx) => {
      const run = await this.load(tx, id, { projectId, userId });
      await this.cancel(tx, run);
    });
    await this.setup?.cleanup(id);
    return { runId: id };
  }
  private async cancel(tx: EntityManager, run: QaRun) {
    for (const branch of run.state.branches) {
      if (['passed', 'failed', 'stopped'].includes(branch.status) && !branch.reviewHandoff) continue;
      delete branch.reviewHandoff;
      delete branch.request;
      delete branch.decision;
      branch.status = run.state.verification && (branch.lease?.writePermitted || branch.status === 'uncertain')
        ? 'uncertain' : 'stopped';
      branch.seq++;
      delete branch.lease;
      delete branch.challenge;
      await this.events?.append(tx, run, branch, 'stopped');
    }
    await this.persist(tx, run);
  }
}
