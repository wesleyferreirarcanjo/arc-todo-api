import { ConflictException, Injectable, Logger, Optional } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DataSource, EntityManager } from 'typeorm';
import { isUUID } from 'class-validator';
import { QaPolicy } from './policy';
import { QaEnvironments } from './qa-permissions.module';
import { QaRun } from './qa-run.entity';
import { FixtureLedger, type CleanupReceipt } from './fixture-ledger.entity';
import { QaCredentials } from './credentials';
import { isDeepStrictEqual } from 'node:util';
import { fixtureDataset, inboxDataset, inboxDraft, inboxHref, inboxCheckpoint, type Dataset } from '../qa-worker/recipe';
import { allowsFixtureSetup } from '../workflows/test-environment';
import type { ReviewBinding } from '../tasks/verification-plan';

export type FixtureProfile = Dataset & {
  origin: string; role: string; permissions: string[];
  // Only the trusted, isolated launcher can pin a reviewed decision on a run.
  review?: { binding: ReviewBinding; expiresAt: number; href?: string };
};
type Fixture = ReturnType<typeof fixtureDataset>[number] | ReturnType<typeof inboxDataset>[number];
type IsolatedContext = { runId: string; branchId: string; leaseId: string };
export type ReviewStart = IsolatedContext & {
  intent: 'start' | 'cancel'; userId: string; projectId: string;
  decisionId: string; fingerprint: string; taskLink?: string;
};

class ReviewBlocker extends Error {}
function checkReview(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new ReviewBlocker(reason);
}
async function readTwice<T>(read: () => Promise<T>) {
  try {
    return await read();
  } catch {
    return read();
  }
}

// No live provider. Implementations must serialize by key, attest the effective
// account and atomically check the full scope, handle and exclusive ownership on delete.
export abstract class FixtureGateway {
  abstract open(scope: Scope, secret: string): Promise<{
    role: string;
    permissions: string[];
    inspect?(): Promise<{
      origin: string; accountId: string; build: string; fixtureRevision: string;
      visible: string[]; expiresAt: number; challenge?: boolean;
      // Only a private mock with outbound webhooks disabled may attest this grant.
      inbox?: {
        channel: string; mock: boolean; disposable: boolean; inboundOnly: boolean;
        authorizedRevision: string; rows: (ReturnType<typeof inboxDataset>[number] & { id: string })[];
      };
    }>;
    request(action: 'lookup' | 'prepare' | 'remove', key: string, data: Fixture, handle?: string):
      Promise<(Scope & { key: string; id: string; shared: boolean }) | null>;
  }>;
}

type Resource = {
  fixture?: Fixture;
  name: string;
  routine: string;
  method: 'api' | 'database' | 'ui';
  count: number;
  dependsOn?: string[];
  cleanup: 'remove' | 'retain';
};
type Recipe = {
  origin: string;
  account: string;
  shared?: boolean;
  resetRoutine?: string;
  databaseRoutines?: string[];
  resources: Resource[];
};
type Scope = {
  projectId: string;
  runId: string;
  environmentRef: string;
  accountId: string;
  workflowId: string;
  origin: string;
  tabId: string;
};
type RecordHandle = { id: string; key: string; runId: string; environmentRef: string };
const name = (v: unknown): v is string => typeof v === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(v);
function requireSafe(condition: unknown): asserts condition {
  if (!condition) throw new ConflictException('Fixture setup unavailable');
}

@Injectable()
export class QaSetup {
  constructor(
    private db: DataSource,
    private environments: QaEnvironments,
    private policy: QaPolicy,
    @Optional() private gateway?: FixtureGateway,
  ) {}

  private timer?: NodeJS.Timeout;

  onModuleInit() {
    this.timer = setInterval(
      () => void this.recover().catch(() => Logger.error('Fixture recovery failed', QaSetup.name)),
      60000,
    );
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  private async recover() {
    if (this.gateway) {
      const expired: { id: string }[] = await this.db.query(`SELECT id FROM qa_runs
        WHERE active AND jsonb_array_length(state->'branches') = 1
          AND state #> '{branches,0,isolated,review}' IS NOT NULL
          AND LEAST((state #>> '{branches,0,isolated,review,expiresAt}')::bigint,
                    (state #>> '{branches,0,lease,until}')::bigint) <= $1 LIMIT 50`, [Date.now()]);
      for (const { id } of expired) await this.stopReview(id);
    }
    const runs: { id: string }[] = await this.db.query(`SELECT DISTINCT r.id FROM qa_runs r
     JOIN qa_fixture_ledger l ON r.id=l.run_id
     WHERE NOT r.active AND l.status IN ('reserved','owned')
       AND NOT EXISTS (SELECT FROM jsonb_array_elements(r.state->'branches') b WHERE b->>'status' IN ('manual','ai','decision','pending-diagnosis'))
     LIMIT 50`);
    for (const { id } of runs) await this.cleanup(id);
  }

  private async recipe(project: string, env: string, ref: string): Promise<Recipe> {
    requireSafe([project, env, ref].every(name));
    return JSON.parse(await readFile(join('.okf', 'test', project, env, ref + '.json'), 'utf8'));
  }

  // The project's gateway must enforce ownership atomically on removal and
  // serialize lookups and mutations by key, including after client timeouts.
  private async request(
    scope: Scope,
    resource: Resource,
    action: 'lookup' | 'prepare' | 'remove' | 'validate',
    key: string,
    dependencies: string[] = [],
    handle?: string,
  ): Promise<RecordHandle | null> {
    const response = await fetch(scope.origin + '/.well-known/qa-fixtures/' + resource.routine, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ...scope,
        method: resource.method,
        action,
        key,
        dependencies,
        handle,
      }),
    });
    requireSafe(response.ok);
    const record = await response.json();
    if (action === 'validate') {
      requireSafe(
        record?.approved === true &&
          record.method === resource.method &&
          record.routine === resource.routine &&
          (resource.name !== 'reset' || record.exclusiveReset === true),
      );
      return null;
    }
    return record;
  }

  private async lock(tx: EntityManager, id: string) {
    const run = await tx.findOne(QaRun, { where: { id }, lock: { mode: 'pessimistic_write' } });
    requireSafe(run);
    return run;
  }

  private async plan(run: QaRun, branchId: string, start?: ReviewStart) {
    const { projectId, userId, state, id: runId } = run;
    const branch = state.branches.find((b) => b.id === branchId);
    const revision = state.revision;
    const environmentRef = state.environment.id;
    requireSafe(branch && revision && revision.draft.environmentRef === environmentRef);
    const profile = branch.isolated;
    const review = profile?.review;
    const inbox = revision.draft.setupRef === inboxCheckpoint.fixtureRevision ||
      review?.binding.checkpoint.fixtureRevision === inboxCheckpoint.fixtureRevision;
    if (inbox) {
      const binding = review?.binding;
      checkReview((start || !run.active) && binding && profile?.role === 'member' &&
        profile.profile === 'small' && profile.maxRecords >= 4 && profile.origin === new URL(inboxHref).origin &&
        review.href === inboxHref && (start?.taskLink === undefined || start.taskLink === inboxHref) &&
        revision.workflowId !== '16566648-9007-41c5-908f-0708c56bee61' &&
        isDeepStrictEqual(revision.draft, inboxDraft()) && binding.hints === 'hidden' &&
        (binding.mode === 'observe' || binding.mode === 'interact') &&
        Object.entries(inboxCheckpoint).every(([k, v]) => binding.checkpoint[k as keyof typeof inboxCheckpoint] === v), 'invalid-inbox-review');
    }
    const resolve = () => this.environments.resolve(projectId, userId, environmentRef);
    const env = start ? await readTwice(resolve) : await resolve();
    if (start) {
      checkReview(review && profile && start.intent === 'start' &&
        this.matchesReview(run, start), 'stale-decision');
      const pin = review.binding.checkpoint;
      checkReview(revision.projectId === projectId && pin.workflowId === revision.workflowId &&
        pin.revisionId === revision.id && pin.environment === environmentRef && pin.persona === branch.persona &&
        revision.draft.steps.some(s => s.id === pin.stepId && s.action === 'manual' && s.checkpoint === 'manual'),
        'stale-workflow');
      checkReview(Number.isSafeInteger(review.expiresAt) && review.expiresAt > Date.now(), 'expired-grant');
      checkReview(env.deployedBuild === pin.build && state.environment.deployedBuild === pin.build, 'wrong-build');
      checkReview(allowsFixtureSetup(env, profile.origin, revision.workflowId, branch.persona) &&
        allowsFixtureSetup(state.environment, profile.origin, revision.workflowId, branch.persona), 'grant-required');
      if (inbox) checkReview([env, state.environment].every(e => e.grants.some(g =>
        g.workflowId === pin.workflowId && g.accountId === pin.persona &&
        g.origin === profile.origin && g.operations.includes('navigate'))), 'grant-required');
      if (start.taskLink !== undefined) {
        const link = URL.canParse(start.taskLink) && new URL(start.taskLink);
        checkReview(link && link.origin === profile.origin && link.protocol === 'https:' &&
          !link.username && !link.password, 'use-test-link');
      }
      checkReview(profile.profile !== 'empty', 'empty-dataset');
      checkReview(this.gateway && env.credentialRefs[branch.persona], 'sign-in-unavailable');
    }
    const recipe: Recipe = profile ? {
      origin: profile.origin,
      account: branch.persona,
      resources: (inbox ? inboxDataset(runId) : fixtureDataset(profile, runId)).map((fixture, i) => ({
        fixture, name: 'record-' + i, routine: 'review', method: 'api', count: 1, cleanup: 'remove',
      })),
    } : await this.recipe(projectId, environmentRef, revision.draft.setupRef);
    const { origin, account: accountId } = recipe;
    requireSafe(
      env.kind === 'test' &&
        env.deployedBuild === state.environment.deployedBuild &&
        origin.startsWith('https://') &&
        accountId === branch.persona &&
        Array.isArray(recipe.resources),
    );
    const scope = {
      projectId,
      runId,
      environmentRef,
      accountId,
      workflowId: revision.workflowId,
      origin,
      tabId: branchId,
    };
    let session: Awaited<ReturnType<FixtureGateway['open']>> | undefined;
    if (profile) {
      requireSafe(this.gateway && revision.draft.personaRefs.includes(accountId) &&
        allowsFixtureSetup(state.environment, origin, revision.workflowId, accountId) &&
        allowsFixtureSetup(env, origin, revision.workflowId, accountId) &&
        name(profile.role) && Array.isArray(profile.permissions) && profile.permissions.every(name));
      const credentials = new QaCredentials();
      const token = credentials.issue(env, scope);
      session = await this.gateway.open({ ...scope }, credentials.resolveCredential(token, scope));
      const matches = session.role === profile.role && Array.isArray(session.permissions) &&
        session.permissions.length === profile.permissions.length &&
        session.permissions.every(p => name(p) && profile.permissions.includes(p)) &&
        new Set(session.permissions).size === session.permissions.length;
      if (start) checkReview(matches, 'wrong-persona');
      requireSafe(matches);
    }
    const inspect = async (handles?: string[]) => {
      if (!start || !review) return;
      checkReview(session?.inspect, 'inspection-required');
      const actual = await readTwice(() => session!.inspect!());
      const pin = review.binding.checkpoint;
      checkReview(!actual.challenge, 'sign-in-required');
      checkReview(actual.origin === origin, 'wrong-origin');
      checkReview(actual.accountId === accountId, 'wrong-persona');
      checkReview(actual.build === pin.build, 'wrong-build');
      checkReview(actual.fixtureRevision === pin.fixtureRevision, 'stale-dataset');
      if (inbox) {
        const channel = actual.inbox;
        checkReview(channel?.mock === true && channel.disposable === true && channel.inboundOnly === true &&
          channel.channel === runId && channel.authorizedRevision === revision.id, 'inbox-grant-required');
        if (handles) {
          const rows = inboxDataset(runId).map((data, i) => ({ ...data, id: handles[i] }));
          checkReview(isDeepStrictEqual(channel.rows, rows) && actual.visible.length === rows.length,
            'invalid-inbox-list');
        }
      }
      const expiresAt = Math.min(review.expiresAt, actual.expiresAt, branch.lease!.until);
      checkReview(Number.isSafeInteger(actual.expiresAt) && expiresAt > Date.now(), 'expired-grant');
      if (handles) checkReview(Array.isArray(actual.visible) && handles.length &&
        handles.every(id => actual.visible.includes(id)), 'dataset-not-visible');
      return { origin, build: actual.build, fixtureRevision: actual.fixtureRevision, expiresAt };
    };
    const observed = await inspect();
    const request = async (resource: Resource, action: 'validate' | 'lookup' | 'prepare' | 'remove',
      key: string, dependencies: string[] = [], handle?: string) => {
      if (!session) return this.request(scope, resource, action, key, dependencies, handle);
      if (action === 'validate') return null;
      requireSafe(resource.fixture);
      const send = () => session!.request(action, key, resource.fixture!, handle);
      const record = start && action === 'lookup' ? await readTwice(send) : await send();
      requireSafe(record === null || (record?.shared === false &&
        Object.entries(scope).every(([field, value]) => record[field as keyof Scope] === value)));
      return record;
    };
    const authorize = (
      operation: 'setup' | 'create' | 'delete',
      target: string,
      ownedRecords: string[] = [],
    ) => {
      const decision = this.policy.authorize(
        { ...scope, active: true, ownerId: userId, environment: env, ownedRecords },
        { ...scope, operation, target, consequence: 'fixture-' + operation },
        {
          origin,
          tabId: branchId,
          target,
          state: revision.draft.setupRef,
          consent: true,
          manual: false,
        },
      );
      requireSafe(decision === 'allow');
    };
    const resources: Resource[] = [];
    const seen = new Set<string>();
    if (state.viewportPlan?.requiresReset) requireSafe(recipe.shared === true);
    if (recipe.shared) {
      requireSafe(name(recipe.resetRoutine));
      recipe.resources.unshift({
        name: 'reset',
        method: 'api',
        routine: recipe.resetRoutine,
        count: 1,
        cleanup: 'retain',
      });
    }
    for (const resource of recipe.resources) {
      const { name: id, method, routine, count, cleanup, dependsOn = [] } = resource;
      if (method === 'database')
        requireSafe(
          Array.isArray(recipe.databaseRoutines) && recipe.databaseRoutines.includes(routine),
        );
      requireSafe(
        (id !== 'reset' || (recipe.shared && routine === recipe.resetRoutine)) &&
          name(id) &&
          !seen.has(id) &&
          name(routine) &&
          ['api', 'database', 'ui'].includes(method) &&
          Number.isInteger(count) &&
          count > 0 &&
          resources.length + count <= 100 &&
          ['remove', 'retain'].includes(cleanup) &&
          Array.isArray(dependsOn) &&
          dependsOn.every((d) => seen.has(d)),
      );
      authorize('setup', routine);
      if (id !== 'reset') authorize('create', routine);
      if (cleanup === 'remove')
        requireSafe(
          env.grants.some(
            (g) =>
              g.accountId === accountId &&
              g.workflowId === scope.workflowId &&
              g.origin === origin &&
              g.operations.includes('delete'),
          ),
        );
      seen.add(id);
      for (let i = 0; i < count; i++) resources.push(resource);
    }
    requireSafe(resources.length || profile?.profile === 'empty');
    const digest = createHash('sha256')
      .update(JSON.stringify(profile ? [scope, resources, profile, revision.id, env.deployedBuild] : [scope, resources]))
      .digest('hex');
    return { resources, digest, authorize, request, actualRole: session?.role, inspect, observed };
  }

  async prepare(runId: string, setupRef: string, environmentRef: string, branchId?: string) {
    return (await this.provision(runId, branchId, { setupRef, environmentRef })).owned;
  }

  async prepareRun({ runId, branchId, leaseId }: IsolatedContext) {
    requireSafe(name(runId) && name(branchId) && name(leaseId));
    const result = await this.provision(runId, branchId, { leaseId });
    requireSafe(result.actualRole && result.seed !== undefined);
    return { ...result, actualRole: result.actualRole, seed: result.seed };
  }

  private matchesReview(run: QaRun, start: ReviewStart) {
    const [branch] = run.state.branches;
    const binding = branch?.isolated?.review?.binding;
    return run.state.branches.length === 1 && run.userId === start.userId && run.projectId === start.projectId &&
      branch.id === start.branchId &&
      (branch.status === 'leased' || (start.intent === 'cancel' && branch.reviewHandoff)) && branch.lease?.id === start.leaseId &&
      branch.attempts.at(-1)?.action === 'reset' && binding?.version === 1 &&
      binding.decisionId === start.decisionId && binding.fingerprint === start.fingerprint;
  }

  private async stopReview(id: string, start?: ReviewStart) {
    const stopped = await this.db.transaction(async tx => {
      const run = await this.lock(tx, id);
      const [branch] = run.state.branches;
      const review = branch?.isolated?.review;
      if (!run.active || run.state.branches.length !== 1 || !review || (branch.status !== 'leased' && !branch.reviewHandoff) ||
          !branch.lease || (start ? !this.matchesReview(run, start) :
            Math.min(review.expiresAt, branch.lease.until) > Date.now())) return false;
      delete branch.reviewHandoff;
      branch.status = 'stopped';
      run.active = false;
      await tx.save(run);
      return true;
    });
    if (stopped) return this.cleanup(id);
  }

  async prepareReview(input: ReviewStart) {
    const blocked = (blocker: string) => ({ ready: false as const, blocker });
    if (!this.gateway || !['start', 'cancel'].includes(input?.intent)) return blocked('start-required');
    const start = { ...input };
    const { runId, branchId, leaseId, userId, projectId, decisionId, fingerprint } = start;
    if (![runId, branchId, userId, projectId].every(id => isUUID(id)) ||
        ![leaseId, decisionId, fingerprint].every(name))
      return blocked('invalid-start');
    const run = await this.db.manager.findOneBy(QaRun, { id: runId, userId, projectId, active: true });
    if (!run || !this.matchesReview(run, start)) return blocked('stale-decision');
    try {
      checkReview(start.intent === 'start', 'cancelled');
      const { actualRole, owned, cleanup, receipt } = await this.provision(runId, branchId, { leaseId, start });
      checkReview(receipt && actualRole && receipt.expiresAt > Date.now(), 'expired-grant');
      return { ready: true as const, runId, branchId, decisionId, fingerprint, actualRole, owned, cleanup, ...receipt };
    } catch (error) {
      if (error instanceof ReviewBlocker && error.message === 'preparing') return blocked('preparing');
      const result = await this.stopReview(runId, start);
      if (result?.unresolved.length) return blocked('reconcile-ownership');
      return blocked(error instanceof ReviewBlocker ? error.message : 'verify-setup-access');
    }
  }

  private async provision(runId: string, branchId: string | undefined,
    context: { leaseId: string; start?: ReviewStart } | { setupRef: string; environmentRef: string }) {
    const start = 'leaseId' in context ? context.start : undefined;
    // Commit reservations before making any mutating request.
    const reservation = await this.db.transaction(async (tx) => {
      const run = await this.lock(tx, runId);
      const branch = run.state.branches.find((b) =>
        branchId ? b.id === branchId : b.status === 'leased',
      );
      requireSafe(
        run.active &&
          branch?.lease &&
          branch.lease.until > Date.now() &&
          branch.attempts.at(-1)?.action === 'reset' &&
          ('leaseId' in context
            ? branch.isolated && branch.status === 'leased' && branch.lease.id === context.leaseId
            : !branch.isolated && run.state.environment.id === context.environmentRef &&
              run.state.revision?.draft.setupRef === context.setupRef),
      );
      requireSafe(!!branch.isolated?.review === !!start);
      const plan = await this.plan(run, branch.id, start);
      const where = { runId, branchId: branch.id };
      const rows = await tx.find(FixtureLedger, { where, order: { position: 'ASC' } });
      const fresh = !rows.length;
      if (fresh) {
        for (const [position] of plan.resources.entries()) {
          const row = Object.assign(new FixtureLedger(), where, {
            key: randomUUID(),
            position,
            digest: plan.digest,
            status: 'reserved' as const,
            handle: null,
          });
          await tx.save(row);
          rows.push(row);
        }
      }
      requireSafe(
        rows.length === plan.resources.length &&
          rows.every(
            (r) => r.digest === plan.digest && ['reserved', 'owned', 'retained'].includes(r.status),
          ),
      );
      return { where, lease: branch.lease.id, digest: plan.digest, fresh };
    });
    return this.db.transaction(async (tx) => {
      const run = await this.lock(tx, runId);
      const branch = run.state.branches.find((b) => b.id === reservation.where.branchId);
      requireSafe(
        run.active &&
          branch?.lease &&
          branch.lease.id === reservation.lease &&
          branch.lease.until > Date.now(),
      );
      const { resources, digest, request, actualRole, inspect, observed } = await this.plan(run, branch.id, start);
      requireSafe(digest === reservation.digest);
      const rows = await tx.find(FixtureLedger, {
        where: reservation.where,
        order: { position: 'ASC' },
      });
      requireSafe(rows.length === resources.length && rows.every((r) => r.digest === digest));
      for (const row of rows)
        await request(resources[row.position], 'validate', row.key);
      const handles: string[] = [];
      for (const row of rows) {
        const resource = resources[row.position];
        const dependencies = handles.filter((_, i) =>
          resource.dependsOn?.includes(resources[i].name),
        );
        const existing = row.handle;
        let found = await request(resource, 'lookup', row.key);
        if (found === null && !row.handle) {
          requireSafe(branch.lease.until > Date.now());
          if (start) {
            // Only the invocation that committed the reservation may ever send the write.
            checkReview(reservation.fresh, 'preparing');
            checkReview(observed && observed.expiresAt > Date.now(), 'expired-grant');
            try {
              found = await request(resource, 'prepare', row.key, dependencies);
            } catch {
              found = await request(resource, 'lookup', row.key);
              checkReview(found, 'reconcile-ownership');
            }
          } else found = await request(resource, 'prepare', row.key, dependencies);
        }
        requireSafe(
          found &&
            found.runId === runId &&
            found.environmentRef === run.state.environment.id &&
            found.key === row.key &&
            name(found.id) &&
            (!existing || existing === found.id) &&
            !handles.includes(found.id),
        );
        row.handle = found.id;
        row.status = resource.cleanup === 'retain' ? 'retained' : 'owned';
        handles.push(found.id);
        await tx.save(row);
      }
      branch.fixtureHandles = rows.filter((r) => r.status === 'owned').map((r) => r.handle!);
      const receipt = await inspect(branch.fixtureHandles);
      if (receipt) branch.lease.until = receipt.expiresAt;
      await tx.save(run);
      const cleanup: CleanupReceipt = { runId, keys: rows.map(r => r.key) };
      return { owned: branch.fixtureHandles, actualRole, seed: branch.isolated?.seed, cleanup, ...(receipt && { receipt }) };
    });
  }

  async cleanup(runId: string) {
    return this.db.transaction(async (tx) => {
      const run = await this.lock(tx, runId);
      requireSafe(
        !run.active && !run.state.branches.some((b) => ['manual', 'ai', 'decision', 'pending-diagnosis'].includes(b.status)),
      );
      const rows = await tx.find(FixtureLedger, { where: { runId }, order: { position: 'ASC' } });
      const result = {
        removed: [] as string[],
        retained: [] as string[],
        unresolved: [] as string[],
      };
      const blocked = new Set<string>();
      for (const row of rows.reverse()) {
        if (row.status === 'removed' || row.status === 'retained') {
          result[row.status].push(row.handle ?? row.key);
          continue;
        }
        try {
          requireSafe(!blocked.has(row.branchId));
          const { resources, digest, authorize, request } = await this.plan(run, row.branchId);
          requireSafe(digest === row.digest);
          const resource = resources[row.position];
          if (resource.cleanup === 'retain') row.status = 'retained';
          else {
            const found = await request(resource, 'lookup', row.key);
            if (found !== null) {
              requireSafe(
                found.key === row.key &&
                  found.environmentRef === run.state.environment.id &&
                  found.runId === runId &&
                  name(found.id) &&
                  (!row.handle || row.handle === found.id),
              );
              row.handle = found.id;
              authorize('delete', found.id, [found.id]);
              requireSafe(
                (await request(resource, 'remove', row.key, [], found.id)) === null,
              );
            }
            row.status = 'removed';
          }
          result[row.status].push(row.handle ?? row.key);
        } catch {
          blocked.add(row.branchId);
          row.status = 'review';
          result.unresolved.push(row.key);
          Logger.warn('Fixture ownership or cleanup requires review: ' + row.key, QaSetup.name);
        }
        await tx.save(row);
      }
      return result;
    });
  }
}
