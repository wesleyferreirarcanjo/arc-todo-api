import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { RunScope } from './credentials';
import { QaEnvironment, Operation, operations } from './environment.entity';

interface Branch extends RunScope {
  workflowId: string;
  tabId: string;
}
export interface QaContext extends Branch {
  environment: QaEnvironment;
  ownerId: string;
  active: boolean;
  ownedRecords: readonly string[];
}
export interface QaIntent extends Branch {
  origin: string;
  operation: Operation;
  target: string;
  consequence: string;
}
export interface QaObservation {
  origin: string;
  tabId: string;
  target: string;
  state: string;
  consent: boolean;
  manual: boolean;
}
type Decision = 'allow' | 'challenge' | 'deny';

function exactOrigin(value: string) {
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) && url.origin === value;
  } catch {
    return false;
  }
}

// The runner supplies live consent, ownership and state independently of the acting model.
function permitted(ctx: QaContext, intent: QaIntent, page: QaObservation) {
  const { environment } = ctx;
  const { operation, origin, target, tabId } = intent;
  const keys = [
    'projectId',
    'runId',
    'environmentRef',
    'accountId',
    'workflowId',
    'tabId',
  ] as const;
  return (
    ctx.active === true &&
    page.consent === true &&
    page.manual === false &&
    [ctx.ownerId, target, page.state, intent.consequence].every(
      (value) => typeof value === 'string' && value.trim(),
    ) &&
    keys.every(
      (key) =>
        typeof ctx[key] === 'string' &&
        ctx[key].trim() &&
        ctx[key] === intent[key],
    ) &&
    environment.id === ctx.environmentRef &&
    environment.projectId === ctx.projectId &&
    page.tabId === tabId &&
    page.origin === origin &&
    page.target === target &&
    exactOrigin(origin) &&
    Array.isArray(environment.origins) &&
    environment.origins.includes(origin) &&
    operations.includes(operation) &&
    (!['update', 'delete'].includes(operation) ||
      (Array.isArray(ctx.ownedRecords) && ctx.ownedRecords.includes(target))) &&
    Array.isArray(environment.grants) &&
    environment.grants.some(
      (grant) =>
        grant?.accountId === ctx.accountId &&
        grant.workflowId === ctx.workflowId &&
        grant.origin === origin &&
        Array.isArray(grant.operations) &&
        grant.operations.includes(operation),
    )
  );
}

function binding(ctx: QaContext, intent: QaIntent, page: QaObservation) {
  return JSON.stringify([
    ctx.ownerId,
    ctx.projectId,
    ctx.environmentRef,
    ctx.environment.kind,
    ctx.environment.deployedBuild,
    ctx.runId,
    ctx.accountId,
    ctx.workflowId,
    intent.operation,
    intent.origin,
    intent.tabId,
    intent.target,
    page.state,
    intent.consequence,
  ]);
}

@Injectable()
export class QaPolicy {
  // Process-local decisions fail closed on restart or handoff to another runner.
  private readonly approvals = new Map<
    string,
    { token: string; binding: string; expires: number }
  >();

  invalidate(runId: string) {
    this.approvals.delete(runId);
  }

  approve(
    ownerId: string,
    ctx: QaContext,
    intent: QaIntent,
    page: QaObservation,
  ) {
    this.invalidate(ctx.runId);
    if (
      ownerId !== ctx.ownerId ||
      this.authorize(ctx, intent, page) !== 'challenge'
    )
      throw new Error('QA approval unavailable');
    const token = randomUUID();
    this.approvals.set(ctx.runId, {
      token,
      binding: binding(ctx, intent, page),
      expires: Date.now() + 120000,
    });
    return token;
  }

  authorize(
    ctx: QaContext,
    intent: QaIntent,
    page: QaObservation,
    approval?: string,
  ): Decision {
    const pending = this.approvals.get(ctx.runId);
    // Consume before any external I/O, including a send that might time out.
    this.invalidate(ctx.runId);
    if (!permitted(ctx, intent, page)) return 'deny';
    if (approval !== undefined)
      return pending &&
        pending.token === approval &&
        pending.expires > Date.now() &&
        pending.binding === binding(ctx, intent, page)
        ? 'allow'
        : 'deny';
    return ctx.environment.kind === 'test' ? 'allow' : 'challenge';
  }

  async dispatch(
    ctx: QaContext,
    intent: QaIntent,
    page: QaObservation,
    send: () => void | Promise<void>,
    approval?: string,
  ): Promise<Decision> {
    const decision = this.authorize(ctx, intent, page, approval);
    if (decision === 'allow') await send();
    return decision;
  }

  evidence(intent: QaIntent) {
    return { operation: intent.operation, input: '[masked]', capture: null };
  }
}
