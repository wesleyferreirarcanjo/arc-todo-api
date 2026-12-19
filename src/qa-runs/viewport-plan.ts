import { BadRequestException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Branch, RunState } from './run-state';
import type { WorkflowDraft } from '../workflows/workflow.entity';
import type { ViewportPlan, Viewport, Discovery } from '../qa-worker/viewports';
export const defaultWidths = [320, 375, 430, 768, 1024, 1440, 1920];
const issues = [
  'unreadable-stylesheet',
  'unsupported-query',
  'container-only',
  'discovery-limit',
  'discovery-failed',
];
export type Matrix = Required<ViewportPlan> &
  Omit<Viewport, 'width'> & {
    skipped: { width?: number; reason: string; persona?: string }[];
    requiresReset: boolean;
  };

function addWidths(plan: Matrix, widths: number[]) {
  const added: number[] = [];
  const seen = new Set([...plan.widths, ...plan.skipped.map((s) => s.width)]);
  for (const width of widths) {
    if (seen.has(width)) continue;
    seen.add(width);
    if (plan.skipped.length >= 1024) {
      if (!plan.skipped.some((s) => s.reason === 'discovery-limit'))
        plan.skipped.push({ reason: 'discovery-limit' });
      break;
    }
    if (width < 1 || width > 4096) plan.skipped.push({ width, reason: 'out-of-range' });
    else if (plan.widths.length >= plan.maxWidths) plan.skipped.push({ width, reason: 'budget' });
    else {
      added.push(width);
      plan.widths.push(width);
    }
  }
  plan.widths.sort((a, b) => a - b);
  return added;
}

export function matrix(
  input: ViewportPlan,
  draft: WorkflowDraft | undefined,
  personas: string[],
  maxSteps: number,
): Matrix {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    !draft ||
    new Set(personas).size !== personas.length
  )
    throw new BadRequestException('Invalid viewport selection');
  const {
    widths = defaultWidths,
    discover = false,
    maxWidths = 32,
    height = 900,
    deviceScaleFactor = 1,
    locale = 'en-US',
  } = input;
  if (
    !Array.isArray(widths) ||
    !widths.length ||
    widths.length > 256 ||
    !widths.every((w) => Number.isInteger(w) && w >= 1 && w <= 4096) ||
    typeof discover !== 'boolean' ||
    !Number.isInteger(maxWidths) ||
    maxWidths < 1 ||
    maxWidths > 64 ||
    !Number.isInteger(height) ||
    height < 1 ||
    height > 4096 ||
    !Number.isFinite(deviceScaleFactor) ||
    deviceScaleFactor < 0.5 ||
    deviceScaleFactor > 3 ||
    typeof locale !== 'string' ||
    !locale ||
    locale.length > 64
  )
    throw new BadRequestException('Invalid viewport plan');
  let canonical: string;
  try {
    canonical = Intl.getCanonicalLocales(locale)[0];
  } catch {
    throw new BadRequestException('Invalid viewport locale');
  }
  const limit = Math.min(maxWidths, Math.floor(maxSteps / (personas.length * draft.steps.length)));
  if (!limit) throw new BadRequestException('Insufficient steps for one viewport');
  const requiresReset =
    (personas.length > 1 || (limit > 1 && (discover || new Set(widths).size > 1))) &&
    draft.steps.some((step) => step.sideEffects?.length || step.action === 'manual');
  if (requiresReset && (!draft.setupRef || ['fresh', 'none', 'guest'].includes(draft.setupRef)))
    throw new BadRequestException('Repeated effects require an approved isolated reset');
  const plan: Matrix = {
    widths: [],
    discover,
    maxWidths: limit,
    height,
    deviceScaleFactor,
    locale: canonical,
    browser: 'chromium',
    zoom: 1,
    setupRef: draft.setupRef,
    skipped: [],
    requiresReset,
  };
  addWidths(plan, widths);
  return plan;
}

export function cases(
  personas: string[],
  stepId: string,
  plan?: Matrix,
  widths = plan?.widths,
): Branch[] {
  return (widths ?? [undefined]).flatMap((width) =>
    personas.map((persona): Branch => ({
      id: randomUUID(),
      persona,
      stepId,
      seq: 0,
      status: 'reset',
      retries: 0,
      stalled: 0,
      fixtureHandles: [],
      attempts: [],
      approvals: [],
      ...(plan &&
        width && {
          viewport: {
            width,
            height: plan.height,
            deviceScaleFactor: plan.deviceScaleFactor,
            locale: plan.locale,
            browser: plan.browser,
            zoom: plan.zoom,
            setupRef: plan.setupRef,
          },
        }),
    })),
  );
}

export function viewportProgress(state: RunState) {
  const plan = state.viewportPlan;
  if (!plan) return;
  const blocked = state.branches.find(b =>
    ['budget', 'reset-failed', 'uncertain', 'stopped'].includes(b.status),
  );
  if (!blocked) return plan;
  const skipped = [...plan.skipped];
  for (const b of state.branches) {
    if (b.viewport && !b.attempts.some(a => a.action !== 'reset'))
      skipped.push({ width: b.viewport.width, reason: blocked.status, persona: b.persona });
  }
  return { ...plan, skipped };
}

export function expand(state: RunState, data: Discovery) {
  const plan = state.viewportPlan;
  if (
    !plan?.discover ||
    !state.revision ||
    !data ||
    !Array.isArray(data.widths) ||
    data.widths.length > 512 ||
    !data.widths.every((w) => Number.isSafeInteger(w)) ||
    !Array.isArray(data.issues) ||
    data.issues.length > issues.length ||
    !data.issues.every((i) => issues.includes(i))
  )
    throw new BadRequestException('Invalid viewport discovery');
  for (const reason of data.issues)
    if (!plan.skipped.some((s) => s.reason === reason)) plan.skipped.push({ reason });
  const added = addWidths(plan, data.widths);
  if (added.length)
    state.branches.push(
      ...cases(
        [...new Set(state.branches.map((b) => b.persona))],
        state.revision.draft.entry,
        plan,
        added,
      ),
    );
}
