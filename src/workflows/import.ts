import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { WorkflowDraft } from './workflow.entity';

// Only trusted server inventory may enroll a dedicated local repository or attest review.
export abstract class TestRepositories {
  abstract approved(projectId: string): Promise<{
    projectId: string;
    repository: string;
    root: string;
    reviewed: ReadonlySet<string>;
    dependencies: string[];
  } | null>;
}

type Step = WorkflowDraft['steps'][number];
const actions = new Map<string, Step['action']>([
  ['click', 'click'],
  ['input', 'fill'],
  ['select', 'select'],
  ['checkbox', 'check'],
  ['radio', 'check'],
  ['navigate', 'navigate'],
  ['assert', 'assert'],
  ['pause', 'manual'],
  ['manual', 'manual'],
]);

function valid(value: unknown): asserts value {
  if (!value)
    throw new BadRequestException('Invalid or unsanitized workflow recording');
}
function obj(value: unknown): asserts value is Record<string, unknown> {
  valid(value && typeof value === 'object' && !Array.isArray(value));
}
function label(value: unknown): asserts value is string {
  valid(
    typeof value === 'string' &&
      value.trim() &&
      value.length <= 512 &&
      !/data:|https?:\/\/[^/]*@|[\x00-\x1f]/i.test(value),
  );
}
function ref(value: unknown): asserts value is string {
  label(value);
  valid(/^[\w.-]+$/.test(value));
}

// Reuse the workflow primary key as the atomic import key, including on concurrent retries.
export function importId(project: string, source: string, revision: number) {
  const hex = createHash('sha256')
    .update(JSON.stringify([project.toLowerCase(), source, revision]))
    .digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    '8' + hex.slice(13, 16),
    '8' + hex.slice(17, 20),
    hex.slice(20, 32),
  ].join('-');
}

export function recordingDraft(
  project: string,
  source: string,
  revision: number,
  copy: unknown,
) {
  obj(copy);
  ref(source);
  valid(
    Number.isSafeInteger(revision) &&
      revision > 0 &&
      copy.id === source &&
      copy.revision === revision,
  );
  label(copy.name);
  label(copy.origin);
  valid(
    /^https?:\/\//.test(copy.origin) &&
      URL.canParse(copy.origin) &&
      new URL(copy.origin).origin === copy.origin,
  );
  valid(
    Array.isArray(copy.steps) && copy.steps.length && copy.steps.length <= 1000,
  );
  const draftId = importId(project, source, revision);
  const screens: WorkflowDraft['screens'] = [];
  const steps: Step[] = [];
  for (const raw of copy.steps) {
    obj(raw);
    ref(raw.id);
    label(raw.action);
    label(raw.route);
    valid(/^\/(?![\/\\])[^?#]*$/.test(raw.route));
    let screen = screens.find((s) => s.description === raw.route);
    if (!screen) {
      screen = {
        id: draftId + '/screen-' + screens.length,
        description: raw.route,
        version: 1,
      };
      screens.push(screen);
    }
    const action = raw.manual
      ? 'manual'
      : (actions.get(raw.action) ?? 'manual');
    const locator = raw.locator ?? {};
    obj(locator);
    const target: Record<string, string | boolean> = {};
    for (const key of [
      'testId',
      'id',
      'name',
      'ariaLabel',
      'role',
      'tag',
      'css',
      'text',
    ]) {
      const value = locator[key];
      if (value) {
        label(value);
        target[key] = value;
      }
    }
    for (const key of ['role', 'name']) {
      const value = raw[key];
      if (value) {
        label(value);
        target[key === 'role' ? 'accessibleRole' : 'accessibleName'] = value;
      }
    }
    if (raw.value !== undefined) {
      label(raw.value);
      valid(
        action !== 'manual' &&
          /^(?:\{\{[\w.-]+\}\}|\$\{[\w.-]+\})$/.test(raw.value),
      );
      target.value = raw.value;
    }
    if (typeof raw.checked === 'boolean') target.checked = raw.checked;
    const expected: string[] = [];
    if (raw.observedState) {
      obj(raw.observedState);
      const { kind, label: name } = raw.observedState;
      valid(kind === 'dialog' || kind === 'form');
      label(name);
      expected.push(kind + ' visible: ' + name);
    }
    if (raw.expect) {
      obj(raw.expect);
      for (const key of ['text', 'url', 'state', 'value']) {
        const value = raw.expect[key];
        if (value !== undefined) {
          label(value);
          if (key === 'value') valid(/^\{\{[\w.-]+\}\}$/.test(value));
          if (key === 'url') valid(!/[?#]/.test(value));
          expected.push(key + ': ' + value);
        }
      }
    }
    let checkpoint: Step['checkpoint'] =
      action === 'manual' ? 'manual' : 'none';
    if (raw.checkpoint) {
      obj(raw.checkpoint);
      checkpoint = 'manual';
      if (raw.checkpoint.kind === 'auto') {
        ref(raw.checkpoint.baselineFrameRef);
        expected.push(
          'Review masked baseline ' + raw.checkpoint.baselineFrameRef,
        );
      }
    }
    if (action === 'manual') target.review = raw.action;
    steps.push({
      id: raw.id,
      action,
      target: action === 'navigate' ? raw.route : JSON.stringify(target),
      screenId: screen.id,
      preconditions: [raw.route],
      outcome: {
        expected: expected.length ? expected : ['Review expected outcome'],
        forbidden: ['Unapproved side effects'],
        deadlineMs: 5000,
      },
      checkpoint,
      requiresAi: false,
      sideEffects: [],
    });
  }
  const end = steps[steps.length - 1];
  steps.push({
    ...end,
    id: draftId + '/end',
    action: 'pass',
    target: 'Finish',
    checkpoint: 'none',
    preconditions: [],
  });
  const draft: WorkflowDraft = {
    module: 'Recordings',
    journey: copy.name,
    entry: steps[0].id,
    screens,
    steps,
    edges: steps.slice(1).map((step, i) => ({
      from: steps[i].id,
      to: step.id,
      condition: 'success',
    })),
    personaRefs: [],
    environmentRef: 'unassigned',
    setupRef: 'unassigned',
    mode: 'offline',
    budgets: { maxSteps: steps.length, timeoutMs: 5000 * steps.length },
    provenance: `extension-review:${source}@${revision} ${copy.origin}`,
  };
  if (copy.guideRevision !== undefined) {
    valid(
      Number.isSafeInteger(copy.guideRevision) &&
        Number(copy.guideRevision) > 0,
    );
    draft.provenance += ' guide@' + copy.guideRevision;
  }
  return { draftId, draft };
}
