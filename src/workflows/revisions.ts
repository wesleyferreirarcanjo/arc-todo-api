import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { isUUID } from 'class-validator';
import { DataSource, In } from 'typeorm';
import { ProjectAccessService } from '../projects/project-access.service';
import {
  actions,
  Workflow,
  WorkflowDraft,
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
      'id action target screenId dependencies preconditions outcome checkpoint requiresAi sideEffects onTargetChange includeInClef',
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
          text(observedValue) &&
          observedValue.trim() === observedValue &&
          observedValue.length <= 120 &&
          /^[\p{L}\p{N} .,_!()-]+$/u.test(observedValue) &&
          !/(?:password|passwd|secret|token|api[_-]?key|authorization|bearer|[a-z0-9_-]{32})/i.test(observedValue) &&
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

@Injectable()
export class WorkflowRevisions {
  constructor(
    private readonly db: DataSource,
    private readonly access: ProjectAccessService,
  ) {}

  async saveRevision(
    projectId: string,
    workflowId: string,
    baseRevision: number,
    draft: WorkflowDraft,
    userId: string,
  ) {
    await this.access.assertProjectAccess(userId, projectId);
    requireValid(
      isUUID(workflowId) &&
        Number.isSafeInteger(baseRevision) &&
        baseRevision >= 0,
    );
    validateDraft(draft);
    return this.db.transaction(async (manager) => {
      if (!baseRevision)
        await manager
          .createQueryBuilder()
          .insert()
          .into(Workflow)
          .values({ id: workflowId, projectId })
          .orIgnore()
          .execute();
      const revision = baseRevision + 1;
      const changed = await manager.update(
        Workflow,
        { projectId, id: workflowId, latestRevision: baseRevision },
        { latestRevision: revision },
      );
      if (changed.affected !== 1)
        throw new ConflictException('Workflow revision changed');
      for (const screen of draft.screens) {
        await manager
          .createQueryBuilder()
          .insert()
          .into(WorkflowScreenVersion)
          .values({ ...screen, projectId, authorId: userId })
          .orIgnore()
          .execute();
        const saved = await manager.findOneByOrFail(WorkflowScreenVersion, {
          projectId,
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
        projectId,
        workflowId,
        revision,
        authorId: userId,
        draft,
      });
      return manager.findOneByOrFail(WorkflowRevision, {
        projectId,
        workflowId,
        revision,
      });
    });
  }

  async getRevision(
    projectId: string,
    workflowId: string,
    revision: number,
    userId: string,
  ) {
    await this.access.assertProjectAccess(userId, projectId);
    requireValid(isUUID(workflowId) && bounded(revision));
    const row = await this.db.manager.findOneBy(WorkflowRevision, {
      projectId,
      workflowId,
      revision,
    });
    if (!row) throw new NotFoundException('Workflow revision not found');
    return row;
  }

  async resolve(projectId: string, userId: string, refs: string[] | 'all') {
    await this.access.assertProjectAccess(userId, projectId);
    const repo = this.db.getRepository(WorkflowRevision);
    if (refs === 'all')
      return repo
        .createQueryBuilder('r')
        .innerJoin(
          Workflow,
          'w',
          'w.projectId=r.projectId AND w.id=r.workflowId AND w.publishedRevision=r.revision',
        )
        .where('r.projectId=:projectId', { projectId })
        .andWhere("r.draft->>'provenance' NOT LIKE 'extension-review:%'")
        .orderBy('r.workflowId')
        .getMany();
    requireValid(
      Array.isArray(refs) &&
        refs.length &&
        refs.every((id) => isUUID(id)) &&
        new Set(refs).size === refs.length,
    );
    const rows = await repo.findBy({ projectId, id: In(refs) });
    if (rows.length !== refs.length)
      throw new NotFoundException('Workflow revision not found');
    if (
      rows.some((row) => row.draft.provenance.startsWith('extension-review:'))
    )
      throw new BadRequestException('Review imported workflows before running');
    const byId = new Map(rows.map((row) => [row.id, row]));
    return refs.map((id) => byId.get(id)!);
  }
}
