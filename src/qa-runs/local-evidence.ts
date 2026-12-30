import type { QaEnvironment, Operation } from './environment.entity';
import type { QaRun } from './qa-run.entity';
import type { Authorization, Branch, Observation } from './run-state';
import type { Evidence } from './events';

const maskProfile = 'local-v1';
const everyPath = '/*';
type ReviewedPage = { path: string; mask: string[]; skip?: string[] };

const newId = /^(\d{1,20}|[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12})$/i;
/**
 * One `:id` of a listed test page, as a whole path segment or the whole value of one query parameter, stands for
 * the id of a record the run just created. The same rule as the extension's `reviewedPage`.
 */
function newRecord(listed: string, origin: string, path?: string) {
  if (!path?.startsWith('/') || !URL.canParse(path, origin) || new URL(path, origin).href !== origin + path) return false;
  const [head, tail, more] = listed.split(':id');
  if (tail === undefined || more !== undefined) return false;
  const whole = head.includes('?') ? /[?&][^=&#]+=$/.test(head) && /^(&|$)/.test(tail)
    : head.endsWith('/') && /^([/?]|$)/.test(tail);
  return whole && path.startsWith(head) && path.endsWith(tail) &&
    newId.test(path.slice(head.length, path.length - tail.length));
}

function covers(page: ReviewedPage, origin: string, path: string | undefined, test: boolean) {
  if (page.path !== everyPath) return page.path === path || (test && newRecord(page.path, origin, path));
  if (!path?.startsWith('/') || !URL.canParse(path, origin)) return false;
  const url = new URL(path, origin);
  return url.href === origin + path &&
    !url.pathname.toLowerCase().split('/').some((part) => page.skip!.includes(part));
}
// A client cannot supply this marker in a JSON observation.
const verified = new WeakSet<Evidence>();
export function verifiedProductionFrame(frame: Evidence) {
  return verified.has(frame);
}

function productionPages(run: QaRun, origin: string): ReviewedPage[] {
  const raw = process.env.QA_PRODUCTION_CAPTURE;
  const { environment, revision, options } = run.state;
  if (!raw || !revision || options.browser !== 'local' || !origin.startsWith('https://')) return [];
  let config;
  let every;
  try {
    config = JSON.parse(raw);
    every = JSON.parse(process.env.QA_PRODUCTION_CAPTURE_PAGES || 'null');
  } catch {
    console.error('Invalid QA_PRODUCTION_CAPTURE or QA_PRODUCTION_CAPTURE_PAGES JSON, production capture disabled');
    return [];
  }
  if (config?.userId !== run.userId || config.environmentId !== environment.id || config.origin !== origin)
    return [];
  const pages = config.revisions?.[revision.id];
  if (Array.isArray(pages))
    return pages.filter(p => p?.path !== everyPath && Array.isArray(p?.mask) && p.mask.length);
  // Any authored workflow, except pages with a skipped word in their address.
  const { mask = [], skip } = every ?? {};
  return Array.isArray(mask) && Array.isArray(skip) && skip.length &&
    skip.every(s => typeof s === 'string' && /^[a-z0-9-]+$/.test(s)) ? [{ path: everyPath, mask, skip }] : [];
}
const omissions = new Set([
  'off', 'failures-only', 'unavailable', 'interrupted', 'masking-failed',
  'too-large', 'denied', 'unapproved', 'production', 'storage-full', 'invalid-frame',
]);

function reviewed(run: QaRun, branch: Branch, env: QaEnvironment, origin: string, operation: Operation) {
  const { revision, environment } = run.state;
  if (!revision || revision.projectId !== run.projectId || env.id !== environment.id ||
      env.deployedBuild !== environment.deployedBuild) return [];
  const pages = (source: QaEnvironment): ReviewedPage[] => {
    if (source.kind !== environment.kind || source.projectId !== run.projectId ||
        !source.origins.includes(origin)) return [];
    const grant = source.grants.find((g) => g.workflowId === revision.workflowId &&
      g.accountId === branch.persona && g.origin === origin && g.operations.includes(operation));
    if (source.kind === 'production' && grant) return productionPages(run, origin);
    return source.kind === 'test' && Array.isArray(grant?.reviewedPages)
      ? grant.reviewedPages.filter((p) => p?.path !== everyPath) : [];
  };
  const live = pages(env);
  return pages(environment).filter((page) =>
    typeof page?.path === 'string' && page.path.startsWith('/') &&
    URL.canParse(page.path, origin) && new URL(page.path, origin).href === origin + page.path &&
    Array.isArray(page.mask) && page.mask.every((s) => typeof s === 'string' && s.trim()) &&
    live.some((p) => p?.path === page.path && JSON.stringify([p.mask, p.skip]) === JSON.stringify([page.mask, page.skip])),
  ).map(({ path, mask, skip }) => ({ path, mask, ...(skip && { skip }) }));
}

/** The owner allowed this test site, workflow and persona to film itself, now and when the run started. */
export function films(run: QaRun, branch: Branch, env: QaEnvironment, origin: string) {
  return [run.state.environment, env].every((e) => e.kind === 'test' && e.origins.includes(origin) &&
    e.grants.some((g) => g.film === true && g.accountId === branch.persona && g.origin === origin &&
      g.workflowId === run.state.revision?.workflowId));
}

/** A local step may change data only on a filming test site whose grant names each effect. */
export function allowsEffects(run: QaRun, branch: Branch, env: QaEnvironment, origin: string, effects: string[]) {
  return films(run, branch, env, origin) && env.grants.some((g) => g.film && g.accountId === branch.persona &&
    g.origin === origin && g.workflowId === run.state.revision?.workflowId &&
    effects.every((effect) => (g.operations as string[]).includes(effect)));
}

export function approveCapture(
  run: QaRun, branch: Branch, env: QaEnvironment, body: Authorization, decision: string,
) {
  const lease = branch.lease!;
  delete lease.capture;
  const { origin, tabId, target } = body.observation;
  const attempt = branch.attempts.at(-1);
  const passive = ['assert', 'pass'].includes(attempt?.action ?? '');
  // Authored workflows send a check as navigate. Recorded test workflows still send submit.
  const expected = attempt?.action === 'navigate' || passive ? ['navigate'] : ['submit'];
  if (passive && env.kind === 'test') expected.push('submit');
  if (decision !== 'allow' || attempt?.action === 'reset' || target !== attempt?.stepId ||
      !/^local:.+:(\d+)$/.test(lease.worker) || !lease.worker.endsWith(':' + tabId) ||
      !expected.includes(body.operation)) return;
  const reviewedPages = reviewed(run, branch, env, origin, body.operation);
  if (!reviewedPages.length) return;
  lease.capture = { origin, operation: body.operation };
  return { maskProfile, reviewedPages, ...(films(run, branch, env, origin) && { film: true }) };
}

export function localEvidence(
  run: QaRun, branch: Branch, env: QaEnvironment, observation: Observation,
): Evidence {
  const frame = observation.evidence;
  const elapsedMs = frame?.elapsedMs;
  const meta = {
    elapsedMs: typeof elapsedMs === 'number' && Number.isSafeInteger(elapsedMs) &&
      elapsedMs >= 0 && elapsedMs <= 60000 ? elapsedMs : undefined,
  };
  if (env.kind !== run.state.environment.kind ||
      (env.kind !== 'test' && (env.kind !== 'production' || !branch.lease?.capture)))
    return { ...meta, captureReason: 'production' };
  const base = { ...meta, geometry: frame?.geometry };
  const grant = branch.lease?.capture;
  if (!grant || !branch.attempts.at(-1)?.authorized)
    return { ...base, captureReason: 'unapproved' };
  if (!frame || frame.captureReason || (!frame.before && !frame.after))
    return { ...base, captureReason: frame?.captureReason && omissions.has(frame.captureReason)
      ? frame.captureReason : 'unavailable' };
  const pages = reviewed(run, branch, env, grant.origin, grant.operation);
  if (frame.origin !== grant.origin || frame.maskProfile !== maskProfile ||
      ![frame.beforePath, frame.afterPath].every((path) => pages.some((p) => covers(p, grant.origin, path, env.kind === 'test'))))
    return { ...base, captureReason: 'unapproved' };
  const pair = { ...base, before: frame.before, after: frame.after };
  if (env.kind === 'production') verified.add(pair);
  return pair;
}
