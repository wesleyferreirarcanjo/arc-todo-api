import type { QaEnvironment, Operation } from './environment.entity';
import type { QaRun } from './qa-run.entity';
import type { Authorization, Branch, Observation } from './run-state';
import type { Evidence } from './events';

const maskProfile = 'local-v1';
// A client cannot supply this marker in a JSON observation.
const verified = new WeakSet<Evidence>();
export function verifiedProductionFrame(frame: Evidence) {
  return verified.has(frame);
}

function productionPages(run: QaRun, origin: string): { path: string; mask: string[] }[] {
  const raw = process.env.QA_PRODUCTION_CAPTURE;
  const { environment, revision, options } = run.state;
  if (!raw || !revision || options.browser !== 'local' || !origin.startsWith('https://')) return [];
  let config;
  try {
    config = JSON.parse(raw);
  } catch {
    console.error('Invalid QA_PRODUCTION_CAPTURE JSON, production capture disabled');
    return [];
  }
  if (config?.userId !== run.userId || config.environmentId !== environment.id || config.origin !== origin)
    return [];
  const pages = config.revisions?.[revision.id];
  return Array.isArray(pages) ? pages.filter(p => Array.isArray(p?.mask) && p.mask.length) : [];
}
const omissions = new Set([
  'off', 'failures-only', 'unavailable', 'interrupted', 'masking-failed',
  'too-large', 'denied', 'unapproved', 'production', 'storage-full', 'invalid-frame',
]);

function reviewed(run: QaRun, branch: Branch, env: QaEnvironment, origin: string, operation: Operation) {
  const { revision, environment } = run.state;
  if (!revision || revision.projectId !== run.projectId || env.id !== environment.id ||
      env.deployedBuild !== environment.deployedBuild) return [];
  const pages = (source: QaEnvironment) => {
    if (source.kind !== environment.kind || source.projectId !== run.projectId ||
        !source.origins.includes(origin)) return [];
    const grant = source.grants.find((g) => g.workflowId === revision.workflowId &&
      g.accountId === branch.persona && g.origin === origin && g.operations.includes(operation));
    if (source.kind === 'production' && grant) return productionPages(run, origin);
    return source.kind === 'test' && Array.isArray(grant?.reviewedPages) ? grant.reviewedPages : [];
  };
  const live = pages(env);
  return pages(environment).filter((page) =>
    typeof page?.path === 'string' && page.path.startsWith('/') &&
    URL.canParse(page.path, origin) && new URL(page.path, origin).href === origin + page.path &&
    Array.isArray(page.mask) && page.mask.every((s) => typeof s === 'string' && s.trim()) &&
    live.some((p) => p?.path === page.path && JSON.stringify(p.mask) === JSON.stringify(page.mask)),
  ).map(({ path, mask }) => ({ path, mask }));
}

export function approveCapture(
  run: QaRun, branch: Branch, env: QaEnvironment, body: Authorization, decision: string,
) {
  const lease = branch.lease!;
  delete lease.capture;
  const { origin, tabId, target } = body.observation;
  const attempt = branch.attempts.at(-1);
  const passive = env.kind === 'production' && ['assert', 'pass'].includes(attempt?.action ?? '');
  if (decision !== 'allow' || attempt?.action === 'reset' || target !== attempt?.stepId ||
      !/^local:.+:(\d+)$/.test(lease.worker) || !lease.worker.endsWith(':' + tabId) ||
      body.operation !== (attempt.action === 'navigate' || passive ? 'navigate' : 'submit')) return;
  const reviewedPages = reviewed(run, branch, env, origin, body.operation);
  if (!reviewedPages.length) return;
  lease.capture = { origin, operation: body.operation };
  return { maskProfile, reviewedPages };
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
      ![frame.beforePath, frame.afterPath].every((path) => pages.some((p) => p.path === path)))
    return { ...base, captureReason: 'unapproved' };
  const pair = { ...base, before: frame.before, after: frame.after };
  if (env.kind === 'production') verified.add(pair);
  return pair;
}
