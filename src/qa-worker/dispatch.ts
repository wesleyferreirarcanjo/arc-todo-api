import type { Comparison } from '../qa-runs/diagnosis';
import type { Viewport } from './viewports';
import { measureLayout, LayoutRules, Measurement } from './layout-check';
import { screenshot } from './live';
import { randomUUID, createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { frame, Session, verify } from './browser';

export type Job = {
  verification?: boolean;
  viewport?: Viewport;
  discover?: boolean;
  runId: string;
  manual?: boolean;
  observed?: string;
  branchId: string;
  seq: number;
  leaseId: string;
  until: number;
  projectId: string;
  revisionId: string;
  setupRef: string;
  persona: string;
  mode: string;
  replayAction?: Action;
  decision?: { action: string; state: string; expiresAt: number };
  environment: { id: string; origins: string[]; kind: string };
  step: {
    id: string;
    action: string;
    target?: string;
    requiresAi?: boolean;
    preconditions?: string[];
    outcome?: { expected?: string[]; deadlineMs: number; forbidden?: string[] };
  };
};
export type Action = {
  action: string;
  target?: string;
  layout?: LayoutRules;
  reviewedPages?: { path: string; mask: string[] }[];
  selector?: string;
  value?: string;
  role?: 'button' | 'textbox' | 'link' | 'checkbox' | 'combobox';
  name?: string;
  inputRef?: string;
  beforeCheck?: Action['check'];
  path?: string;
  expect: { selector: string; text: string };
  waitMs?: number;
  nextStepId?: string;
  effect?: { path: string; method: string; operation: 'submit' | 'create' };
  check?: { path: string; status: number; body: string };
};
type Permit = (operation: string, target: string, state: string) => Promise<boolean>;

export async function dispatch(
  session: Session,
  job: Job,
  action: Action,
  authorize: Permit,
  directory: string,
  save = async (path: string, data: string) => writeFile(path, data, { mode: 0o600 }),
  stream?: (ref: string) => Promise<void>,
  valid?: () => Promise<boolean>,
) {
  const page = session.page;
  const origin = job.environment.origins[0];
  const url = (path: string) => {
    const parsed = new URL(path, origin);
    if (parsed.origin !== origin || parsed.username || parsed.password) throw Error('destination');
    return parsed.href;
  };
  const ref = randomUUID() + '.json';
  const frames: number[][][] = [];
  let state = 'initial',
    reason = 'action',
    sent = false,
    confirmed = false,
    navigation = false;
  const evidence: {
    before?: string;
    after?: string;
    sourceState?: string;
    resultState?: string;
    measurement?: Measurement;
    geometry?: { width: number; height: number; x?: number; y?: number };
  } = {};
  let comparison: Comparison | undefined;
  const deadlineMs = job.step.outcome?.deadlineMs ?? 3000;
  const ready = () => page.evaluate(() =>
    document.visibilityState === 'visible' && document.readyState === 'complete' &&
    innerWidth > 0 && innerHeight > 0 && !document.querySelector('[aria-busy=true]') &&
    !document.getAnimations().some((a) => a.playState === 'running' &&
      a.effect?.getTiming().iterations !== Infinity),
  );
  let frameState = state;
  const checkLease = async () => {
    if (job.verification && (!await valid?.() || Date.now() >= job.until)) {
      reason = 'denied';
      throw Error(reason);
    }
  };
  const capture = async () => {
    await checkLease();
    frames.push(await frame(session));
    frameState = createHash('sha256').update(JSON.stringify([page.url(), frames.at(-1)])).digest('hex');
    // Hash semantic structure separately from the exact frame used to authorize actions.
    const signals = await page.evaluate(() => {
      const route = new URL(location.href);
      const elements = Array.from(
        document.querySelectorAll(
          'main,section,form,button,input,select,textarea,dialog,a,h1,h2,[role],[aria-invalid],[aria-busy],[data-state],[data-empty],[data-error],[data-permission]',
        ),
      ).filter((el) => el.getClientRects().length && getComputedStyle(el).visibility === 'visible');
      return [
        route.origin,
        route.pathname,
        route.hash.startsWith('#/') ? route.hash.split('?')[0] : '',
        elements.map((el) => [
          el.tagName,
          el.matches(':invalid'),
          el.matches(':disabled'),
          ...[
            'role',
            'type',
            'aria-invalid',
            'aria-busy',
            'aria-selected',
            'aria-expanded',
            'aria-checked',
            'open',
            'data-state',
            'data-empty',
            'data-error',
            'data-permission',
          ].map((attr) => el.getAttribute(attr)),
        ]),
      ];
    });
    const hash = createHash('sha256').update(JSON.stringify(signals)).digest('hex');
    if (frames.length === 1) {
      evidence.sourceState = hash;
      evidence.geometry = page.viewportSize() ?? undefined;
      evidence.before = await screenshot(session, job, action);
    } else {
      evidence.resultState = hash;
      evidence.after = undefined;
    }
    await checkLease();
    await save(join(directory, ref), JSON.stringify(frames));
    if (stream) await stream(ref);
  };
  const permit = async (operation: string, target: string) => {
    state = createHash('sha256')
      .update(JSON.stringify([page.url(), await frame(session)]))
      .digest('hex');
    if (
      !(await authorize(operation, target, state)) ||
      Date.now() >= job.until ||
      state !==
        createHash('sha256')
          .update(JSON.stringify([page.url(), await frame(session)]))
          .digest('hex')
    ) {
      reason = 'denied';
      throw Error(reason);
    }
  };
  try {
    if (
      !['offline', 'assisted'].includes(job.mode) ||
      (job.step.requiresAi && job.mode !== 'assisted') ||
      job.environment.kind !== 'test' ||
      action.action !== job.step.action ||
      action.target !== job.step.target ||
      !action.expect?.text ||
      session.blocked ||
      !Number.isFinite(job.until) || Date.now() >= job.until ||
      (page.url() !== 'about:blank' && new URL(page.url()).origin !== origin) ||
      (['click','fill','select','check'].includes(action.action) && !action.role && !action.selector?.trim()) ||
      action.value !== undefined ||
      (action.inputRef !== undefined && (!/^QA_INPUT_[A-Z0-9_]{1,64}$/.test(action.inputRef) || !process.env[action.inputRef])) ||
      (action.waitMs ?? 0) < 0 ||
      (action.waitMs ?? 0) > 10000
    )
      throw Error('scope');
    await capture();
    if (job.observed && job.observed !== frameState) {
      return {
        result: 'uncertain',
        state: frameState,
        errors: ['unstable'],
        evidence,
        maskedFrameRef: ref,
      };
    }
    if (job.step.requiresAi) {
      const decision = job.decision;
      if (
        !decision ||
        decision.action !== action.action ||
        decision.state !== frameState ||
        decision.expiresAt <= Date.now()
      ) {
        const roles = await page.evaluate(
          (selector) =>
            Array.from(document.querySelectorAll('button,a,input,select,[role]'))
              .filter(
                (n) => !selector || n.matches(selector) || n.matches('[role=alert],[role=status]'),
              )
              .slice(0, 16)
              .map((n) => n.getAttribute('role') || n.localName)
              .filter((r) =>
                [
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
                ].includes(r),
              ),
          action.selector || action.target,
        );
        return {
          result: 'decision',
          state: frameState,
          roles,
          maskedFrameRef: ref,
          errors: [],
          evidence,
        };
      }
      if (!['click', 'fill', 'select', 'check', 'navigate'].includes(action.action))
        await permit('navigate', page.url());
    }
    const effect = action.effect;
    session.route = async (route) => {
      const req = route.request();
      const destination = req.url();
      const method = req.method();
      if (req.redirectedFrom() || url(destination) !== destination || Date.now() >= job.until) throw Error('blocked');
      const mutation = effect && method === effect.method && destination === url(effect.path);
      if (mutation) {
        if (
          sent ||
          !['POST', 'PUT', 'PATCH'].includes(method) ||
          !['submit', 'create'].includes(effect.operation)
        )
          throw Error('blocked');
        sent = true;
        await permit(effect.operation, action.target!);
      } else if (
        method === 'GET' &&
        req.isNavigationRequest() &&
        req.frame() === page.mainFrame() &&
        !navigation &&
        action.action === 'navigate' &&
        destination === url(action.path!)
      ) {
        navigation = true;
        if (!(await authorize('navigate', destination, state)) || Date.now() >= job.until)
          throw Error('denied');
      } else if (
        method !== 'GET' ||
        !['script', 'stylesheet', 'font', 'image'].includes(req.resourceType())
      )
        throw Error('blocked');
      if (session.blocked || Date.now() >= job.until) throw Error('blocked');
      await checkLease();
      const response = await route.fetch({ maxRedirects: 0, timeout: 5000 });
      if (!response.ok()) throw Error('redirect or HTTP error');
      if (mutation) confirmed = true;
      await route.fulfill({ response });
      await response.dispose();
    };
    const apiCheck = async (check: Action['check']) => {
      if (!check) return;
      const endpoint = url(check.path);
      await permit('navigate', endpoint);
      const started = Date.now();
      await checkLease();
      const result = await page.request.get(endpoint, { timeout: 5000, maxRedirects: 0 });
      try {
        if (check === action.check && result.status() !== check.status) {
          comparison = {
            errorCode: 'api-check', expected: String(check.status), observed: String(result.status()),
            httpStatus: result.status(), elapsedMs: Date.now() - started, deadlineMs, ready: await ready(),
          };
        }
        if (
          !result.ok() ||
          result.status() !== check.status ||
          (await result.text()) !== check.body
        )
          throw Error('api-check');
      } finally {
        await result.dispose();
      }
    };
    await apiCheck(action.beforeCheck);
    const input = action.inputRef ? process.env[action.inputRef] : undefined;
    const locator = action.role
      ? page.getByRole(action.role, { name: action.name, exact: true })
      : page.locator(action.selector ?? 'body');
    switch (action.action) {
      case 'navigate':
        state = frameState;
        await page.goto(url(action.path!));
        break;
      case 'click':
      case 'fill':
      case 'select':
      case 'check':
        if (action.action === 'click' || action.action === 'check') {
          await locator.scrollIntoViewIfNeeded();
          const box = await locator.boundingBox();
          if (box && evidence.geometry) {
            evidence.geometry.x = box.x + box.width / 2;
            evidence.geometry.y = box.y + box.height / 2;
          }
        }
        await permit('submit', action.target!);
        await checkLease();
        if (action.action === 'click') await locator.click();
        if (action.action === 'fill') await locator.fill(input!);
        if (action.action === 'select') await locator.selectOption(input!);
        if (action.action === 'check') await locator.check();
        break;
      case 'assert':
      case 'pass':
      case 'wait':
        break;
      default:
        throw Error('unsupported');
    }
    await capture();
    await delay(action.waitMs ?? 0);
    const deadline = Math.min(10000, Math.max(1, job.step.outcome?.deadlineMs ?? 3000));
    reason = 'missing';
    const started = Date.now();
    try {
      await page
        .getByText(action.expect.text, { exact: true })
        .first()
        .waitFor({ state: 'visible', timeout: deadline });
      reason = await verify(session, action.expect.selector, action.expect.text, deadline);
      if (reason) throw Error(reason);
    } catch (error) {
      if (reason === 'text' || (error as Error).name === 'TimeoutError') {
        const elapsedMs = Date.now() - started;
        const target = page.locator(action.expect.selector);
        const count = await target.count();
        const locator = !count ? 'missing' : count > 1 ? 'ambiguous' :
          await target.isVisible() ? 'found' : 'hidden';
        const value = locator === 'found' ? (await target.innerText()).trim() : locator;
        const reviewed = (s: string) => s.length <= 120 &&
          (job.step.outcome?.expected?.includes(s) || job.step.preconditions?.includes(s) ||
            /^Version \d+\.\d+\.\d+$/.test(s)) ? s : '[masked]';
        reason = locator === 'found' ? 'text' : 'missing';
        comparison = {
          errorCode: locator === 'found' ? 'text' : 'missing',
          expected: reviewed(action.expect.text), observed: locator === 'found' ? reviewed(value) : locator,
          locator, elapsedMs, deadlineMs, ready: await ready(),
        };
      }
      throw error;
    }
    reason = 'api-check';
    await apiCheck(action.check);
    reason = 'forbidden';
    for (const text of job.step.outcome?.forbidden ?? []) {
      if (await page.getByText(text, { exact: true }).filter({ visible: true }).count())
        throw Error(reason);
    }
    await capture();
    if (
      session.blocked ||
      (action.action === 'navigate' && !navigation) ||
      (effect && !confirmed) ||
      Date.now() >= job.until
    )
      throw Error(reason);
    if (job.viewport) {
      reason = 'unstable';
      evidence.measurement = await measureLayout(
        page, job.viewport, action.layout, Math.min(deadline, job.until - Date.now()),
      );
    }
    evidence.after = await screenshot(session, job, action);
    if (session.blocked || Date.now() >= job.until) throw Error('expired');
    return {
      evidence,
      result: 'passed',
      state: frameState,
      maskedFrameRef: ref,
      errors: [],
      nextStepId: action.nextStepId,
    };
  } catch (error) {
    delete evidence.measurement;
    if (session.blocked) reason = 'blocked';
    if ((error as NodeJS.ErrnoException).code === 'ENOSPC') reason = 'storage-full';
    else if (frames.length && !session.blocked)
      await capture().catch(() => console.warn('Cannot capture failure frame'));
    if (evidence.resultState && !session.blocked && !job.verification)
      evidence.after = await screenshot(session, job, action);
    return {
      evidence,
      comparison: comparison && comparison.errorCode === reason ? comparison : undefined,
      result: sent && !confirmed ? 'uncertain' : 'failed',
      state,
      maskedFrameRef: reason === 'storage-full' || !frames.length ? undefined : ref,
      errors: [reason],
    };
  } finally {
    session.route = undefined;
  }
}

export type VolumeScope = {
  kind: 'test'; isolated: true; synthetic: true; dedicated?: boolean; heavyApproved?: boolean;
  runId: string; build: string; revision: string; signal: AbortSignal;
  // Storage is measured in rows, cost in prepaid journey units.
  limits: { workers: number; durationMs: number; requests: number; storage: number; cost: number; memory: number };
};

export function volumeDispatch(scope: VolumeScope, revision: string) {
  const { limits, signal } = scope;
  const bounded = (n: number, max: number) => Number.isSafeInteger(n) && n > 0 && n <= max;
  const heavy = scope.dedicated === true && scope.heavyApproved === true;
  if (scope.kind !== 'test' || scope.isolated !== true || scope.synthetic !== true ||
      ![scope.build, scope.runId, revision].every(s => typeof s === 'string' && s.trim()) ||
      revision !== scope.revision || !(signal instanceof AbortSignal) ||
      !bounded(limits.workers, heavy ? 128 : 8) || !bounded(limits.requests, heavy ? 100000 : 1000) ||
      !bounded(limits.durationMs, heavy ? 3600000 : 60000) ||
      !bounded(limits.storage, heavy ? 10000000 : 10000) ||
      !bounded(limits.memory, Number.MAX_SAFE_INTEGER) || !bounded(limits.cost, Number.MAX_SAFE_INTEGER))
    throw Error('Volume scope denied');

  const started = performance.now();
  const controller = new AbortController();
  const stop = (reason: string) => controller.abort(reason);
  const cancel = () => stop('cancelled');
  signal.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(() => stop('duration'), limits.durationMs);
  let requests = 0;
  return {
    signal: controller.signal, stop,
    allowed() {
      if (signal.aborted) cancel();
      if (performance.now() - started >= limits.durationMs) stop('duration');
      return !controller.signal.aborted;
    },
    reserve(workers: number, rows: number) {
      if (workers > limits.workers || rows > limits.storage ||
          requests + workers > Math.min(limits.requests, limits.cost)) stop('capacity');
      if (!this.allowed()) return false;
      requests += workers;
      return true;
    },
    close() {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
    },
  };
}
