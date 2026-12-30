import { bindResources, type ResourceRun, type ResourceScenario } from './resource-scenario';
import type { Action } from './dispatch';

export type Dataset = {
  profile: 'empty' | 'small' | 'medium' | 'large' | 'extreme';
  seed: number;
  maxRecords: number;
  extremeCount?: number;
};

export function fixtureDataset({ profile, seed, maxRecords, extremeCount }: Dataset, runId: string) {
  const sizes = { empty: 0, small: 4, medium: 20, large: 60, extreme: extremeCount };
  const size = sizes[profile];
  if (typeof runId !== 'string' || !/^[a-zA-Z0-9_-]{1,40}$/.test(runId) ||
      !Number.isSafeInteger(seed) || seed < 0 || seed > 0xffffffff || !Number.isSafeInteger(maxRecords) ||
      maxRecords < 0 || maxRecords > 100 || size === undefined || !Number.isSafeInteger(size) ||
      size > maxRecords || (profile === 'extreme' && size <= sizes.large))
    throw new Error('Invalid fixture limits');
  let state = seed >>> 0;
  return Array.from({ length: size }, (_, index) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return {
      customer: 'customer-' + (index + 1) + '+' + runId + '@example.test',
      amountCents: 100 + state % 100000,
      status: index === 0 ? 'pending' : state % 5 ? 'approved' : 'declined',
      editable: index === 1,
    };
  });
}

export interface Recipe {
  projectId: string;
  revisionId: string;
  environmentId: string;
  origin: string;
  persona: string;
  setupRef: string;
  steps: Record<string, Action>;
}

export type ReviewedStep = {
  id: string;
  action: string;
  target: string;
  outcome: { expected: string[] };
  sideEffects: string[];
};

const text = (value: unknown): value is string => typeof value === 'string' && !!value.trim();

export function preflight(recipe: Recipe, steps: ReviewedStep[]): boolean {
  try {
    const { projectId, environmentId, revisionId, origin, persona, setupRef } = recipe;
    const base = new URL(origin);
    if (
      ![projectId, environmentId, revisionId, persona, setupRef].every(text) ||
      base.origin !== origin ||
      !(
        base.protocol === 'https:' ||
        (base.protocol === 'http:' && base.hostname === '127.0.0.1')
      ) ||
      !Array.isArray(steps) ||
      Object.keys(recipe.steps).length !== steps.length ||
      !steps.some((s) => s.action === 'pass')
    )
      return false;
    const path = (value?: string) =>
      text(value) &&
      value.startsWith('/') &&
      new URL(value, origin).href === origin + value &&
      !value.includes('#');
    return steps.every((step) => {
      const a = recipe.steps[step.id];
      if (
        !a ||
        a.action !== step.action ||
        !text(step.target) ||
        a.target !== step.target ||
        !text(a.expect?.selector) ||
        !text(a.expect.text) ||
        !step.outcome.expected.includes(a.expect.text) ||
        !Number.isSafeInteger(a.waitMs ?? 0) ||
        (a.waitMs ?? 0) < 0 ||
        (a.waitMs ?? 0) > 10000 ||
        a.value !== undefined ||
        (a.nextStepId !== undefined &&
          (a.action === 'pass' || !steps.some((s) => s.id === a.nextStepId)))
      )
        return false;
      const interactive = ['click', 'fill', 'select', 'check'].includes(a.action);
      if (interactive) {
        if (
          a.role !== undefined
            ? a.selector !== undefined ||
              !['button', 'textbox', 'link', 'checkbox', 'combobox'].includes(a.role) ||
              !text(a.name)
            : !text(a.selector)
        )
          return false;
      } else if (
        a.action === 'navigate' ? !path(a.path) : !['pass', 'assert', 'wait'].includes(a.action)
      )
        return false;
      if (
        ['fill', 'select'].includes(a.action)
          ? !text(a.inputRef) || !/^QA_INPUT_[A-Z0-9_]{1,64}$/.test(a.inputRef)
          : a.inputRef !== undefined
      )
        return false;
      const effect = a.effect;
      if (
        effect !== undefined
          ? !interactive ||
            !path(effect.path) ||
            !['POST', 'PUT', 'PATCH'].includes(effect.method) ||
            !['submit', 'create'].includes(effect.operation) ||
            step.sideEffects.length !== 1 ||
            step.sideEffects[0] !== effect.operation
          : step.sideEffects.length !== 0
      )
        return false;
      for (const check of [a.beforeCheck, a.check]) {
        if (
          check !== undefined &&
          (!path(check.path) ||
            !Number.isInteger(check.status) ||
            check.status < 200 ||
            check.status >= 300 ||
            typeof check.body !== 'string')
        )
          return false;
      }
      if (a.reviewedPages === undefined) return true;
      const seen = new Set<string>();
      return (
        Array.isArray(a.reviewedPages) &&
        a.reviewedPages.every((page) => {
          if (!path(page.path) || seen.has(page.path)) return false;
          seen.add(page.path);
          return Array.isArray(page.mask) && page.mask.every(text);
        })
      );
    });
  } catch {
    return false;
  }
}

export async function withResources<T>(
  run: ResourceRun,
  scenario: ResourceScenario,
  backend: (resources: Awaited<ReturnType<typeof bindResources>>) => Promise<T>,
) {
  const resources = await bindResources(run, scenario);
  try {
    return await backend(resources);
  } finally {
    resources.cleanup();
  }
}

export const inboxHref = 'https://postinfinito-web-test.201.23.65.113.sslip.io/inbox';
export const inboxCheckpoint = Object.freeze({
  environment: '0f011bc6-fd1a-4ecb-8953-e18322e433bb', persona: 'member', branchId: 'main',
  stepId: 'inbox-list', expectedState: 'inbox-list-mixed', fixtureRevision: 'inbox-mixed-v1',
});

// A separate, unpublished draft. Both decisions start from fresh copies of this list.
export function inboxDraft(): import('../workflows/workflow.entity').WorkflowDraft {
  const step = {
    screenId: 'inbox', requiresAi: false, preconditions: [], sideEffects: [],
    outcome: { expected: ['inbox-list', 'mixed-read-states'], forbidden: ['empty', 'thread-open', 'highlight'], deadlineMs: 10000 },
  };
  return {
    module: 'Inbox', journey: 'Inbox review', provenance: 'offline-inbox-review', mode: 'offline',
    setupRef: inboxCheckpoint.fixtureRevision, environmentRef: inboxCheckpoint.environment,
    personaRefs: [inboxCheckpoint.persona], entry: 'open', budgets: { maxSteps: 3, timeoutMs: 60000 },
    screens: [{ id: 'inbox', version: 1, description: 'Inbox list' }],
    steps: [
      { ...step, id: 'open', action: 'navigate', target: inboxHref, checkpoint: 'none' },
      { ...step, id: inboxCheckpoint.stepId, action: 'manual', target: 'Inbox', checkpoint: 'manual' },
      { ...step, id: 'end', action: 'pass', target: 'Inbox', checkpoint: 'none' },
    ],
    edges: [{ from: 'open', to: inboxCheckpoint.stepId, condition: 'next' },
      { from: inboxCheckpoint.stepId, to: 'end', condition: 'next' }],
  };
}

// The mock assigns timestamps on receipt. Space the inbound events on a private clock,
// then mark the selected conversations read. Never advance a shared clock.
export function inboxDataset(runId: string) {
  return [
    ['Sol', 'Can we meet on Friday?'], ['Lua', 'Thanks for the update.'],
    ['Mar', 'Is the new collection available?'], ['Flor', 'Do you have another size?'],
  ].map(([name, text], i) => ({
    accountId: runId, from: { id: runId + '-' + i, name: 'QA ' + name }, text,
    minute: [0, 9, 32, 58][i], isRead: i === 0 || i === 2,
  }));
}
