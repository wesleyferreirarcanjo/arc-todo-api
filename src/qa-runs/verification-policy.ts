import { BadRequestException, ConflictException, ForbiddenException, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { VerificationJournal } from '../tasks/verification-journal';
import { applySelection, EnrollmentRequest, Rehearsal } from '../tasks/verification-enrollment';
import { isUUID } from 'class-validator';
import { isDeepStrictEqual } from 'node:util';
import { DataSource, EntityManager, JsonContains } from 'typeorm';
import { Project } from '../projects/project.entity';
import { ProjectAccessService } from '../projects/project-access.service';
import { EligibilitySnapshot, evaluateEligibility } from '../tasks/verification-eligibility';
import { parkVerification } from './control';
import { taskVerification } from '../tasks/verification-plan';
import { previewUpgrade, UpgradeScope, UpgradeSelection } from '../tasks/verification-preview';
import type { ShadowBinding, ShadowScope } from './shadow';
import { QaEnvironment } from './environment.entity';
import { QaRun } from './qa-run.entity';

export type Policy = { mode: 'classic' | 'assisted' | 'automated'; stopped: boolean; epoch: number };
export type Verification = { taskId: string; epoch: number; version: string; eligibility: string };
export type Recovery = { expectedEpoch: number; decisionId?: string; confirm?: boolean };
export type PolicyChange = Omit<Policy, 'epoch'> & {
  requestId: string; expectedEpoch: number; taskId?: string;
};
const classic: Policy = { mode: 'classic', stopped: false, epoch: 0 };

// Only a server-owned inventory may supply these facts. No provider until enrollment.
// Re-read membership, ownership, activity, plan and grants on every invocation.
export abstract class VerificationInventory {
  // Only approved disposable review candidates. Never enumerate shared projects.
  reviewScope?(tx: EntityManager, userId: string): Promise<{ projectId: string; taskId: string }[]>;
  rehearsal?: Rehearsal;
  upgradeOwner?(tx: EntityManager, projectId: string, userId: string): Promise<boolean>;
  upgradeScope?(tx: EntityManager, projectId: string, userId: string): Promise<UpgradeScope | null>;
  abstract read(tx: EntityManager, projectId: string, userId: string, taskId: string): Promise<{
    snapshot: EligibilitySnapshot;
    version: string;
    repository: string;
    granted: boolean;
    guidedReview: boolean;
    // The isolated viewer owns sign-in and setup. Its URL is not a bearer credential.
    // Read back the effective session independently of the approved launch recipe.
    reviews?: {
      exceptionId: string; runId: string; branchId: string; seq: number;
      accountId: string; role: string; screen: string; dataVersion: string;
      observed: { accountId: string; role: string; screen: string; dataVersion: string;
        tabId: string; stateRef: string };
      exploreUrl: string; evidenceRef: string;
      discoverability: boolean; goal: string;
    }[];
    // Current approved results, independently bound to enrollment and deployment by the server.
    transition?: import('../tasks/verification-transition').Transition;
    planning?: import('../tasks/verification-plan').PlanImpact;
    shadow?: ShadowBinding;
    // Current observation only, projected by the approved inventory for this task and actor.
    progress?: {
      planRevision: string;
      state: 'waiting-build' | 'running' | 'blocked' | 'confirmed-failure' | 'human-review';
      runId?: string;
    };
    // Present only for a server-authorized assessment with a verified recovery window.
    completion?: import('../tasks/verification-journal').Completion;
  } | null>;
}

@Injectable()
export class VerificationPolicy {
  constructor(
    private db: DataSource,
    private access: ProjectAccessService,
    @Optional() private inventory?: VerificationInventory,
    @Optional() private config?: ConfigService,
  ) {}

  async shadowPlan(projectId: string, userId: string, taskId: string, scope: ShadowScope) {
    await this.access.assertProjectAccess(userId, projectId);
    return this.db.transaction(async tx => {
      // taskVerification checks project policy before consulting the private inventory.
      let binding: ShadowBinding | undefined;
      const result = await taskVerification(tx, { read: async (...args) => {
        const facts = await this.inventory?.read(...args);
        if (!facts?.shadow || facts.granted !== true) return null;
        binding = facts.shadow;
        return facts;
      } }, projectId, userId, taskId);
      const authorize = (grant?: ShadowBinding) => {
        if (!grant || !result.verificationCoverage.saved || result.verificationPlan.revision !== scope.planRevision ||
            !scope.dataVersion?.trim() || !scope.build?.trim() || !isUUID(scope.environment) ||
            grant.planRevision !== scope.planRevision || grant.dataVersion !== scope.dataVersion ||
            grant.environment !== scope.environment || grant.build !== scope.build) throw new ForbiddenException();
        return grant;
      };
      const grant = authorize(binding);
      const environment = await tx.findOneBy(QaEnvironment, { id: scope.environment, projectId });
      if (environment?.kind !== 'test' || environment.deployedBuild !== scope.build ||
          !environment.origins[0]) throw new ForbiddenException();
      return { plan: result.verificationPlan, environment, grant };
    });
  }

  private async project(tx: EntityManager, id: string, write = false) {
    const project = await tx.findOne(Project, {
      where: { id }, select: ['id', 'acronym', 'verificationPolicy'],
      ...(write && { lock: { mode: 'pessimistic_write' as const } }),
    });
    if (!project || project.acronym.trim().toLowerCase() === 'arj') throw new ForbiddenException();
    return project.verificationPolicy ?? classic;
  }

  private async facts(tx: EntityManager, projectId: string, userId: string, taskId: string) {
    if (!isUUID(taskId)) return null;
    const data = await this.inventory?.read(tx, projectId, userId, taskId);
    if (!data || data.snapshot.project.id !== projectId || data.granted !== true ||
        !data.version?.trim() || !data.repository?.trim()) return null;
    const result = evaluateEligibility(data.snapshot);
    if (!result.eligibleIds.includes(taskId)) return null;
    return { version: data.version, eligibility: result.version, repository: data.repository,
      guidedReview: data.guidedReview === true, reviews: data.reviews, progress: data.progress };
  }

  async board(projectId: string, userId: string) {
    await this.access.assertProjectAccess(userId, projectId);
    const tx = this.db.manager;
    const policy = await this.project(tx, projectId);
    const affectedRunCount = policy.mode === 'classic' || policy.stopped ? 0 :
      await tx.countBy(QaRun, {
        projectId, active: true, state: JsonContains({ verification: { epoch: policy.epoch } }),
      });
    const pending = policy.stopped || (policy.mode === 'classic' && policy.epoch > 0)
      ? await tx.countBy(QaRun, { projectId,
        state: JsonContains({ verification: {}, branches: [{ status: 'uncertain' }] }) }) : 0;
    return { ...policy, affectedRunCount, available: !!this.inventory, ...(pending && { pending }),
      ...(this.inventory?.upgradeScope && await this.inventory.upgradeOwner?.(tx, projectId, userId) === true &&
        { canPreviewUpgrade: true, ...(this.inventory.rehearsal?.projectId === projectId &&
          policy.mode === 'classic' && !policy.stopped && { rehearsal: true }) }) };
  }

  async applySelection(projectId: string, userId: string, input: EnrollmentRequest) {
    await this.access.assertProjectAccess(userId, projectId);
    return this.db.transaction('SERIALIZABLE', async tx => {
      const policy = await this.project(tx, projectId, true);
      const inventory = this.inventory;
      if (!inventory?.rehearsal || inventory.rehearsal.projectId !== projectId ||
          !inventory.upgradeScope || await inventory.upgradeOwner?.(tx, projectId, userId) !== true)
        throw new ForbiddenException();
      if (policy.mode !== 'classic' || policy.epoch !== input?.expectedEpoch || (policy.stopped !== false && !input?.undo))
        throw new ConflictException('Check verification mode and epoch');
      return applySelection(tx, projectId, userId, inventory.rehearsal, input,
        () => inventory.upgradeScope!(tx, projectId, userId));
    });
  }

  async previewUpgrade(projectId: string, userId: string, input: UpgradeSelection) {
    await this.access.assertProjectAccess(userId, projectId);
    return this.db.transaction('SERIALIZABLE', async tx => {
      const policy = await this.project(tx, projectId);
      if (!this.inventory?.upgradeScope || await this.inventory.upgradeOwner?.(tx, projectId, userId) !== true)
        throw new ForbiddenException();
      const scope = await this.inventory.upgradeScope(tx, projectId, userId);
      return previewUpgrade(tx, scope, projectId, userId, policy.epoch, input);
    });
  }

  async verificationCapabilities(projectId: string, userId: string, taskId: string) {
    await this.access.assertProjectAccess(userId, projectId);
    const tx = this.db.manager;
    const policy = await this.project(tx, projectId);
    const facts = policy.mode !== 'classic' && !policy.stopped
      ? await this.facts(tx, projectId, userId, taskId) : null;
    return {
      mode: facts ? policy.mode : 'classic', epoch: policy.epoch, stopped: policy.stopped,
      version: facts?.version ?? null, repository: facts?.repository ?? null,
      eligibility: facts?.eligibility ?? null, guidedReview: facts?.guidedReview ?? false,
      progress: facts?.progress ? {
        state: facts.progress.state, planRevision: facts.progress.planRevision,
        runId: isUUID(facts.progress.runId) ? facts.progress.runId : undefined,
      } : null,
      legacyFallback: !facts, canTransition: false,
    };
  }

  async change(projectId: string, userId: string, input: PolicyChange) {
    if (!this.inventory) throw new ForbiddenException();
    await this.access.assertAdmin(userId);
    if (!input || !isUUID(input.requestId) || typeof input.stopped !== 'boolean' ||
        !['classic', 'assisted', 'automated'].includes(input.mode) ||
        !Number.isSafeInteger(input.expectedEpoch)) throw new BadRequestException();
    return this.db.transaction(async tx => {
      const previous = await this.project(tx, projectId, true);
      if (!Number.isSafeInteger(previous.epoch) || previous.epoch >= Number.MAX_SAFE_INTEGER)
        throw new ConflictException('Invalid verification epoch');
      const next = { mode: input.mode, stopped: input.stopped, epoch: input.expectedEpoch + 1 };
      const [prior] = await tx.query(
        'SELECT policy, actor_id FROM verification_policy_audit WHERE project_id=$1 AND request_id=$2',
        [projectId, input.requestId]);
      if (prior) {
        if (prior.actor_id !== userId || !isDeepStrictEqual(prior.policy, next))
          throw new ConflictException('Request ID already used');
        return prior.policy as Policy;
      }
      if (previous.epoch !== input.expectedEpoch) throw new ConflictException('Stale verification epoch');
      if (!next.stopped && next.mode !== 'classic' &&
          (this.inventory?.rehearsal || !input.taskId || !await this.facts(tx, projectId, userId, input.taskId)))
        throw new ForbiddenException();
      await tx.update(Project, projectId, { verificationPolicy: next });
      await tx.query('INSERT INTO verification_policy_audit(project_id, request_id, actor_id, policy) VALUES ($1,$2,$3,$4)',
        [projectId, input.requestId, userId, next]);
      const runs = await tx.find(QaRun, {
        where: { projectId, state: JsonContains({ verification: { epoch: previous.epoch } }) },
        lock: { mode: 'pessimistic_write' },
      });
      for (const run of runs) if (parkVerification(run)) await tx.save(run);
      return next;
    });
  }

  async recovery(projectId: string, userId: string, input: Recovery) {
    await this.access.assertAdmin(userId);
    if (!input || !Number.isSafeInteger(input.expectedEpoch) ||
        ((input.decisionId !== undefined || input.confirm !== undefined) &&
          (!isUUID(input.decisionId) || input.confirm !== true))) throw new BadRequestException();
    const { config, inventory } = this;
    if (!config || !inventory) throw new ForbiddenException();
    return this.db.transaction(async tx => {
      const policy = await this.project(tx, projectId, true);
      if (policy.epoch !== input.expectedEpoch || (!policy.stopped && policy.mode !== 'classic'))
        throw new ConflictException('Stop verification before recovery');
      const journal = new VerificationJournal(tx, projectId, userId, config, inventory);
      if (input.decisionId) return journal.undo(input.decisionId, true);
      const entries: { id: string; number: number }[] = await tx.query(`
        SELECT j.decision_id AS id, t.task_number AS number FROM verification_journal j
        JOIN tasks t ON t.id=j.task_id AND t.project_id=j.project_id
        WHERE j.project_id=$1 AND j.action='complete' AND NOT EXISTS (
          SELECT 1 FROM verification_journal r WHERE r.project_id=j.project_id
            AND r.decision_id=j.decision_id AND r.action='reverse')
        ORDER BY j.recorded_at DESC`, [projectId]);
      const safe: { id: string; number: number; status: string; queues: number }[] = [];
      const conflicts: { number: number; reason: string }[] = [];
      for (const entry of entries) {
        try {
          const result = await journal.undo(entry.id, false);
          if (result.outcome === 'reversible' && 'restoreStatus' in result)
            safe.push({ ...entry, status: result.restoreStatus, queues: result.queues.length });
          else conflicts.push({ number: entry.number, reason: 'reason' in result ? result.reason : 'scope' });
        } catch (error) {
          if (!(error instanceof ForbiddenException)) throw error;
          conflicts.push({ number: entry.number, reason: 'scope' });
        }
      }
      return { safe, conflicts };
    });
  }

  async reviewEpoch(tx: EntityManager, projectId: string) {
    const policy = await this.project(tx, projectId);
    return this.inventory && !policy.stopped && ['assisted', 'automated'].includes(policy.mode)
      ? policy.epoch : undefined;
  }

  async review(tx: EntityManager, run: QaRun, branch: QaRun['state']['branches'][number],
    item: import('./exceptions').Human) {
    const tag = run.state.verification;
    if (!tag || !await this.current(tx, run)) return;
    const facts = await this.facts(tx, run.projectId, run.userId, tag.taskId);
    if (!facts?.guidedReview || facts.version !== tag.version || facts.eligibility !== tag.eligibility) return;
    const matches = facts.reviews?.filter(g => g.exceptionId === item.exceptionId && g.runId === run.id &&
      g.branchId === branch.id && g.seq === item.seq && g.accountId === branch.persona);
    const grant = matches?.length === 1 ? matches[0] : undefined;
    if (!grant || !grant.goal?.trim() || typeof grant.discoverability !== 'boolean' ||
        !grant.role?.trim() || !grant.screen?.trim() || !grant.dataVersion?.trim() ||
        typeof grant.evidenceRef !== 'string' || !/^[\w.:-]{1,200}$/.test(grant.evidenceRef) || !URL.canParse(grant.exploreUrl)) return;
    const url = new URL(grant.exploreUrl);
    if (url.protocol !== 'https:' || url.origin !== run.state.environment.origins[0] ||
        url.username || url.password || url.hash || url.search) return;
    const { observed, role, screen, dataVersion, discoverability, goal, evidenceRef } = grant;
    if (!observed || observed.role !== role || observed.screen !== screen ||
        observed.dataVersion !== dataVersion || observed.accountId !== branch.persona ||
        observed.tabId !== item.tabId || observed.stateRef !== item.stateRef ||
        branch.page?.tabId !== item.tabId || branch.page.state !== item.stateRef) return;
    return { role, screen, dataVersion, discoverability, goal, evidenceRef, exploreUrl: url.href };
  }

  async current(tx: EntityManager, run: QaRun, starting = false) {
    const { verification: tag, environment, revision, branches, options } = run.state;
    if (tag === undefined) return true;
    if (!tag || !revision || environment.kind !== 'test' || options.browser !== 'remote' ||
        options.clef || !['none', 'fresh', 'guest'].includes(revision.draft.setupRef)) return false;
    const policy = await this.project(tx, run.projectId, starting);
    if (policy.stopped !== false || !Number.isSafeInteger(tag.epoch) || policy.epoch !== tag.epoch || !['assisted','automated'].includes(policy.mode)) return false;
    const facts = await this.facts(tx, run.projectId, run.userId, tag.taskId);
    if (!facts || tag.version !== facts.version || tag.eligibility !== facts.eligibility) return false;
    const live = await tx.findOneBy(QaEnvironment, { projectId: run.projectId, id: environment.id });
    return live?.kind === 'test' && live.deployedBuild === environment.deployedBuild &&
      isDeepStrictEqual(live.origins, environment.origins) && isDeepStrictEqual(live.grants, environment.grants) &&
      branches.every(b => live.grants.some(g => g.workflowId === revision.workflowId &&
        g.accountId === b.persona && g.origin === live.origins[0] && g.operations.includes('navigate')));
  }
}
