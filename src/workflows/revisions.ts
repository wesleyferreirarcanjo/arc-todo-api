import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { isUUID } from 'class-validator';
import { verificationEnabled } from '../qa-runs/verification-enabled';
import { TestRepositories } from './import';
import { isDeepStrictEqual } from 'node:util';
import { DataSource, EntityManager } from 'typeorm';
import { ProjectAccessService } from '../projects/project-access.service';
import {
  actions,
  Workflow,
  WorkflowDraft,
  WorkflowProject,
  WorkflowRevision,
  WorkflowScreenVersion,
} from './workflow.entity';

function requireValid(ok: unknown): asserts ok {
  if (!ok)
    throw new BadRequestException('Invalid workflow graph or unsafe draft');
}
function fields(item: unknown, allowed: string) {
  requireValid(
    item &&
      typeof item === 'object' &&
      !Array.isArray(item) &&
      Object.keys(item).every((key) => allowed.split(' ').includes(key)),
  );
}
function text(value: unknown) {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    !/(?:password|passwd|secret|token|api[_-]?key|authorization)\s*[:=]|bearer\s+\S+|:\/\/[^/\s]+:[^/\s]+@/i.test(
      value,
    )
  );
}
function ref(value: string) {
  return text(value) && /^[\w.-]+(?:\/[\w.-]+)*$/.test(value);
}
function bounded(value: number) {
  return Number.isSafeInteger(value) && value > 0;
}
function strings(items: string[]) {
  return Array.isArray(items) && items.every(text);
}

/** Short plain text that is safe to keep in a workflow. Refuses anything that looks like a secret. */
const shortSafeText = (value: unknown): value is string =>
  typeof value === 'string' && !!text(value) && value.trim() === value && value.length <= 120 &&
  !/(?:password|passwd|secret|token|api[_-]?key|authorization|bearer|[a-z0-9_/-]{32})/i.test(value);
/** An `@` is only allowed in an address that is reserved for tests and can reach nobody. */
const testEmail = /^[\p{L}\p{M}\p{N}._+-]+@(?:example\.com|(?:[a-z0-9-]+\.)+test)$/iu;
export const sampleText = (value: unknown): value is string =>
  shortSafeText(value) && (/^[\p{L}\p{M}\p{N} .,_!()·★/—–-]+$/u.test(value) || testEmail.test(value));
/** What a failing run is expected to show. Narrower than a step value: no CNPJ, link or address. */
export const observedText = (value: unknown): value is string =>
  shortSafeText(value) && /^[\p{L}\p{N} .,_!()-]+$/u.test(value);

export function validateDraft(d: WorkflowDraft) {
  fields(
    d,
    'module journey entry screens steps edges personaRefs environmentRef setupRef mode budgets provenance expectedFailure',
  );
  fields(d.budgets, 'maxSteps timeoutMs');
  requireValid(
    text(d.module) &&
      text(d.journey) &&
      text(d.provenance) &&
      ref(d.entry) &&
      ref(d.environmentRef) &&
      ref(d.setupRef) &&
      Array.isArray(d.personaRefs) &&
      d.personaRefs.every(ref) &&
      ['offline', 'assisted', 'autonomous'].includes(d.mode) &&
      bounded(d.budgets.maxSteps) &&
      bounded(d.budgets.timeoutMs),
  );
  requireValid(
    Array.isArray(d.screens) &&
      Array.isArray(d.steps) &&
      Array.isArray(d.edges),
  );
  const screens = new Set<string>();
  for (const screen of d.screens) {
    fields(screen, 'id version description maskedImageRef');
    requireValid(
      ref(screen.id) &&
        !screens.has(screen.id) &&
        bounded(screen.version) &&
        text(screen.description) &&
        (screen.maskedImageRef === undefined || ref(screen.maskedImageRef)),
    );
    screens.add(screen.id);
  }
  const nodes = new Set<string>();
  const terminals = new Set<string>();
  for (const step of d.steps) {
    fields(
      step,
      'id action target value screenId dependencies preconditions outcome checkpoint requiresAi sideEffects onTargetChange includeInClef',
    );
    if (step.dependencies !== undefined) {
      requireValid(
        Array.isArray(step.dependencies) && step.dependencies.length <= 500,
      );
      const seen = new Set<string>();
      for (const dep of step.dependencies) {
        fields(dep, 'repository ref fingerprint');
        const key = JSON.stringify([dep.repository, dep.ref]);
        requireValid(
          text(dep.repository) &&
            /^[a-zA-Z0-9_.:/-]{1,200}$/.test(dep.repository) &&
            text(dep.ref) &&
            dep.ref.length <= 512 &&
            dep.ref.trim() === dep.ref &&
            text(dep.fingerprint) &&
            dep.fingerprint.length <= 256 &&
            !seen.has(key),
        );
        seen.add(key);
      }
    }
    fields(step.outcome, 'expected forbidden deadlineMs');
    const { expected, forbidden, deadlineMs } = step.outcome;
    requireValid(
      ref(step.id) &&
        !nodes.has(step.id) &&
        screens.has(step.screenId) &&
        actions.includes(step.action) &&
        text(step.target) &&
        (step.value === undefined || (step.action === 'fill' && sampleText(step.value))) &&
        strings(step.preconditions) &&
        (step.onTargetChange === undefined ||
          ['stop', 'manual'].includes(step.onTargetChange)) &&
        (step.includeInClef === undefined ||
          typeof step.includeInClef === 'boolean') &&
        strings(step.sideEffects) &&
        strings(expected) &&
        expected.length &&
        strings(forbidden) &&
        forbidden.length &&
        bounded(deadlineMs) &&
        deadlineMs <= d.budgets.timeoutMs &&
        ['none', 'manual', 'automatic'].includes(step.checkpoint) &&
        typeof step.requiresAi === 'boolean' &&
        !(d.mode === 'offline' && step.requiresAi),
    );
    nodes.add(step.id);
    if (step.action === 'pass' || step.action === 'fail')
      terminals.add(step.id);
  }
  requireValid(nodes.has(d.entry) && terminals.size);
  if (d.expectedFailure !== undefined) {
    fields(d.expectedFailure, 'stepId errorCode observedValue');
    const { stepId, errorCode, observedValue } = d.expectedFailure;
    const step = d.steps.find((s) => s.id === stepId);
    requireValid(step && step.action !== 'fail' && step.action !== 'manual');
    if (errorCode === 'missing') requireValid(observedValue === undefined);
    else {
      requireValid(
        typeof observedValue === 'string' &&
          observedText(observedValue) &&
          (errorCode === 'text' || (errorCode === 'api-check' && /^[1-5]\d\d$/.test(observedValue))),
      );
    }
  }
  const outgoing = new Map<string, string[]>(),
    incoming = new Map<string, string[]>(),
    unbounded = new Map<string, string[]>();
  for (const edge of d.edges) {
    fields(edge, 'from to condition maxVisits');
    requireValid(
      nodes.has(edge.from) &&
        nodes.has(edge.to) &&
        !terminals.has(edge.from) &&
        text(edge.condition),
    );
    outgoing.set(edge.from, [...(outgoing.get(edge.from) ?? []), edge.to]);
    incoming.set(edge.to, [...(incoming.get(edge.to) ?? []), edge.from]);
    if (edge.maxVisits === undefined)
      unbounded.set(edge.from, [...(unbounded.get(edge.from) ?? []), edge.to]);
    else
      requireValid(
        bounded(edge.maxVisits) && edge.maxVisits <= d.budgets.maxSteps,
      );
  }
  function visit(start: Set<string>, links: Map<string, string[]>) {
    const seen = new Set(start);
    for (const id of seen)
      for (const next of links.get(id) ?? []) seen.add(next);
    return seen.size;
  }
  requireValid(
    visit(new Set([d.entry]), outgoing) === nodes.size &&
      visit(terminals, incoming) === nodes.size,
  );
  // Removing explicitly bounded edges must leave a DAG.
  const degree = new Map<string, number>();
  for (const links of unbounded.values())
    for (const id of links) degree.set(id, (degree.get(id) ?? 0) + 1);
  const ready = [...nodes].filter((id) => !degree.has(id));
  for (const id of ready)
    for (const next of unbounded.get(id) ?? []) {
      const remaining = degree.get(next)! - 1;
      degree.set(next, remaining);
      if (!remaining) ready.push(next);
    }
  requireValid(ready.length === nodes.size);
}

export type ReviewCheckpoint = {
  workflowId: string; revisionId: string; branchId: string; stepId: string; persona: string;
  environment: string; build: string; fixtureRevision: string; expectedState: string;
};

// Current branch grants and reviewed revisions come from the scoped server inventory.
export type ReviewedCheckpoint = ReviewCheckpoint & {
  reviewed: boolean; authorized: boolean;
  revision: Pick<WorkflowRevision, 'id' | 'projectId' | 'workflowId' | 'revision' | 'draft'>;
};

export function validCheckpoint(projectId: string, pin: ReviewCheckpoint, current: ReviewedCheckpoint[], maxSteps = 1) {
  if (!pin || !isUUID(pin.workflowId) || !isUUID(pin.revisionId) ||
      ![pin.branchId, pin.stepId, pin.persona, pin.environment, pin.build, pin.fixtureRevision, pin.expectedState]
        .every(text)) return false;
  const matches = current.filter(row => row.workflowId === pin.workflowId && row.revisionId === pin.revisionId &&
    row.stepId === pin.stepId && row.branchId === pin.branchId && row.persona === pin.persona &&
    row.environment === pin.environment);
  if (matches.length !== 1) return false;
  const { reviewed, authorized, revision, ...target } = matches[0];
  if (reviewed !== true || authorized !== true || !isDeepStrictEqual(pin, target) ||
      revision?.projectId !== projectId || revision.id !== pin.revisionId ||
      revision.workflowId !== pin.workflowId || !bounded(revision.revision)) return false;
  const { draft } = revision;
  try {
    validateDraft(draft); // Includes unique IDs and reachability from the entry.
  } catch (error) {
    if (error instanceof BadRequestException) return false;
    throw error;
  }
  const step = draft.steps.find(s => s.id === pin.stepId);
  return !draft.provenance.startsWith('extension-review:') && draft.personaRefs.includes(pin.persona) &&
    draft.environmentRef === pin.environment && bounded(maxSteps) && maxSteps <= draft.budgets.maxSteps &&
    step?.checkpoint === 'manual' && step.action === 'manual';
}

// BR-ACL-26: only this verified Google SSO account, while admin, owns standalone workflows and links.
export const LIBRARY_OWNER_SSO = 'wesleyferreirarcanjo@gmail.com';

@Injectable()
export class WorkflowRevisions {
  constructor(
    private readonly db: DataSource,
    private readonly access: ProjectAccessService,
    @Optional() readonly repositories?: TestRepositories,
  ) {}

  /** Fails closed: exactly one admin carries the owner SSO association and it is this user. */
  async isOwner(userId: string) {
    const rows: { id: string }[] = await this.db.query(
      'SELECT id FROM users WHERE lower(sso_assign)=$1 AND is_admin LIMIT 2',
      [LIBRARY_OWNER_SSO],
    );
    return rows.length === 1 && rows[0].id === userId;
  }

  async assertOwner(userId: string) {
    if (!(await this.isOwner(userId)))
      throw new ForbiddenException('Only the workflow library owner can do this');
  }

  /** Project scope: project access plus a link. Null scope: the library owner only. */
  private async authorize(projectId: string | null, userId: string) {
    if (projectId === null) {
      if (!(await this.isOwner(userId)))
        throw new NotFoundException('Workflow not found');
      return;
    }
    await this.access.assertProjectAccess(userId, projectId);
  }

  private async linked(
    manager: EntityManager,
    projectId: string,
    workflowId: string,
  ) {
    return manager.existsBy(WorkflowProject, { projectId, workflowId });
  }

  async saveRevision(
    projectId: string | null,
    workflowId: string,
    baseRevision: number,
    draft: WorkflowDraft,
    userId: string,
  ) {
    await this.authorize(projectId, userId);
    return this.db.transaction((manager) =>
      this.write(manager, projectId, workflowId, baseRevision, draft, userId),
    );
  }

  /** Caller authorizes. A new workflow saved in a project is linked to it. */
  async write(
    manager: EntityManager,
    projectId: string | null,
    workflowId: string,
    baseRevision: number,
    draft: WorkflowDraft,
    userId: string,
    gitImport = false,
  ) {
    requireValid(
      isUUID(workflowId) &&
        Number.isSafeInteger(baseRevision) &&
        baseRevision >= 0,
    );
    validateDraft(draft);
    if (verificationEnabled && !gitImport) {
      if (draft.provenance.startsWith('git-test:'))
        throw new BadRequestException('Reserved Git provenance');
      if (baseRevision) {
        const previous = await manager.findOneBy(WorkflowRevision, { workflowId, revision: baseRevision });
        if (previous?.draft.provenance.startsWith('git-test:'))
          throw new ConflictException('Edit the enrolled test in Git');
      }
    }
    const created: unknown[] = baseRevision
      ? []
      : await manager.query(
          'INSERT INTO workflows (id) VALUES ($1) ON CONFLICT DO NOTHING RETURNING id',
          [workflowId],
        );
    if (projectId !== null) {
      if (created.length)
        await manager.insert(WorkflowProject, { workflowId, projectId });
      else if (!(await this.linked(manager, projectId, workflowId)))
        throw new NotFoundException('Workflow not found');
    }
    const revision = baseRevision + 1;
    const changed = await manager.update(
      Workflow,
      { id: workflowId, latestRevision: baseRevision },
      { latestRevision: revision },
    );
    if (changed.affected !== 1)
      throw new ConflictException('Workflow revision changed');
    const scopeId = projectId ?? workflowId;
    for (const screen of draft.screens) {
      await manager
        .createQueryBuilder()
        .insert()
        .into(WorkflowScreenVersion)
        .values({ ...screen, scopeId, authorId: userId })
        .orIgnore()
        .execute();
      const saved = await manager.findOneByOrFail(WorkflowScreenVersion, {
        scopeId,
        id: screen.id,
        version: screen.version,
      });
      if (
        saved.description !== screen.description ||
        saved.maskedImageRef !== (screen.maskedImageRef ?? null)
      )
        throw new ConflictException('Screen version changed');
    }
    await manager.insert(WorkflowRevision, {
      workflowId,
      revision,
      authorId: userId,
      draft,
    });
    const row = await manager.findOneByOrFail(WorkflowRevision, {
      workflowId,
      revision,
    });
    if (projectId !== null) row.projectId = projectId;
    return row;
  }

  async getRevision(
    projectId: string | null,
    workflowId: string,
    revision: number,
    userId: string,
  ) {
    await this.authorize(projectId, userId);
    requireValid(isUUID(workflowId) && bounded(revision));
    if (
      projectId !== null &&
      !(await this.linked(this.db.manager, projectId, workflowId))
    )
      throw new NotFoundException('Workflow revision not found');
    const row = await this.db.manager.findOneBy(WorkflowRevision, {
      workflowId,
      revision,
    });
    if (!row) throw new NotFoundException('Workflow revision not found');
    if (projectId !== null) row.projectId = projectId;
    return row;
  }

  async verifyPin(project: string, row: WorkflowRevision) {
    if (!verificationEnabled || !row.draft.provenance.startsWith('git-test:')) return;
    const { readTests } = await import('./test-manifest');
    const commit = row.draft.provenance.split(':')[2];
    const tests = await readTests(this.repositories, project, commit);
    if (!tests.some(test => test.workflowId === row.workflowId && isDeepStrictEqual(test.draft, row.draft)))
      throw new ConflictException('Inconsistent test import');
  }

  /** Revisions runnable in a project: only workflows linked to it. */
  async resolve(projectId: string, userId: string, refs: string[] | 'all') {
    await this.access.assertProjectAccess(userId, projectId);
    const scoped = this.db
      .getRepository(WorkflowRevision)
      .createQueryBuilder('r')
      .innerJoin(
        WorkflowProject,
        'p',
        'p.workflowId=r.workflowId AND p.projectId=:projectId',
        { projectId },
      );
    const inProject = async (rows: WorkflowRevision[]) => {
      for (const row of rows) await this.verifyPin(projectId, row);
      return rows.map((row) => Object.assign(row, { projectId }));
    };
    if (refs === 'all')
      return inProject(
        await scoped
          .innerJoin(
            Workflow,
            'w',
            'w.id=r.workflowId AND w.publishedRevision=r.revision',
          )
          .andWhere("r.draft->>'provenance' NOT LIKE 'extension-review:%'")
          .orderBy('r.workflowId')
          .getMany(),
      );
    requireValid(
      Array.isArray(refs) &&
        refs.length &&
        refs.every((id) => isUUID(id)) &&
        new Set(refs).size === refs.length,
    );
    const rows = await scoped.where('r.id IN (:...refs)', { refs }).getMany();
    if (rows.length !== refs.length)
      throw new NotFoundException('Workflow revision not found');
    if (
      rows.some((row) => row.draft.provenance.startsWith('extension-review:'))
    )
      throw new BadRequestException('Review imported workflows before running');
    const byId = new Map((await inProject(rows)).map((row) => [row.id, row]));
    return refs.map((id) => byId.get(id)!);
  }
}
