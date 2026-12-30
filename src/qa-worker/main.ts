import { discover } from './viewports';
import { isDeepStrictEqual } from 'node:util';
import { readFile } from 'node:fs/promises';
import { preflight, Recipe, ReviewedStep } from './recipe';
import { publish } from './live';
import { setTimeout as delay } from 'node:timers/promises';
import { createHash } from 'node:crypto';
import { startBrowser, Session, frame } from './browser';
import { dispatch, Job } from './dispatch';

type Claim = Job & { fixtureHandles: string[]; reviewedSteps: ReviewedStep[] };

export async function run(
  base: string,
  token: string,
  recipes: Recipe[],
  directory: string,
  signal: AbortSignal,
) {
  if (!token || !Array.isArray(recipes) || !recipes.length) throw Error('Missing configuration');
  const worker = 'qa-remote-1';
  async function post(path: string, body: object) {
    const response = await fetch(base + '/qa-runs/' + path, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ worker, ...body }),
    });
    if (response.status === 409 && path.endsWith('/verification')) return false;
    if (response.status === 409 && path.endsWith('/advance')) return { status: 'stopped' };
    if (!response.ok) throw Error('Runner rejected request');
    const data = await response.text();
    return data ? JSON.parse(data) : null;
  }
  const browser = await startBrowser();
  const sessions = new Map<
    string,
    { recipe: Recipe; session: Session; expires: number; watch?: () => Promise<void> }
  >();
  try {
    while (!signal.aborted) {
      for (const [key, item] of sessions) {
        if (item.expires <= Date.now()) {
          await item.session.close();
          sessions.delete(key);
        } else await item.watch?.();
      }
      const claim: Claim | null = await post('claim', {
        capabilities: [
          'remote',
          ...(process.env.ARC_QA_VERIFICATION === 'on' ? ['verification-v1'] : []),
          'viewports',
          ...Array.from(sessions.values(), (item) => 'tab:' + item.session.tabId),
          'offline',
          'assisted',
          ...(sessions.size >= 2 ? ['resume-only'] : []),
        ],
      });
      if (!claim) {
        await delay(1000);
        continue;
      }
      const { runId, branchId, seq, leaseId, environment, step } = claim;
      if (!/^[a-zA-Z0-9-]+$/.test(runId)) throw Error('Invalid run');
      const scope = { branchId, expectedSeq: seq, leaseId };
      const valid = async () => !claim.verification || await post(runId + '/verification', scope) === true;
      const key = JSON.stringify([runId, branchId]);
      const matches = recipes.filter(
        (r) =>
          r?.projectId === claim.projectId &&
          r.revisionId === claim.revisionId &&
          r.environmentId === environment.id &&
          r.origin === environment.origins[0] &&
          r.persona === claim.persona &&
          r.setupRef === claim.setupRef,
      );
      const recipe = matches.length === 1 ? matches[0] : undefined;
      const approved = recipe && preflight(recipe, claim.reviewedSteps);
      const inputsReady =
        approved &&
        Object.values(recipe.steps).every((a) => !a.inputRef || !!process.env[a.inputRef]);
      const registered =
        approved && Object.prototype.hasOwnProperty.call(recipe.steps, step.id)
          ? recipe.steps[step.id]
          : undefined;
      const publicAction =
        registered && registered.value === undefined ? { ...registered } : undefined;
      if (publicAction) delete publicAction.reviewedPages;
      let session = sessions.get(key)?.session;
      let report: {
        evidence?: object;
        result: string;
        state: string;
        errors: string[];
        maskedFrameRef?: string;
        nextStepId?: string;
      } = {
        result: claim.mode === 'assisted' ? 'uncertain' : 'failed',
        state: 'unavailable',
        errors: [
          !approved
            ? 'unapproved-recipe'
            : !inputsReady
              ? 'missing-input'
              : 'unapproved-or-expired',
        ],
      };
      if (
        recipe &&
        inputsReady &&
        Number.isFinite(claim.until) &&
        environment.kind === 'test' &&
        ['offline', 'assisted'].includes(claim.mode) &&
        Date.now() < claim.until && await valid()
      ) {
        if (step.action === 'reset' && !session && sessions.size < 2) {
          session = await browser(claim.viewport);
          if (
            !(await session.page.context().cookies()).length &&
            session.page.url() === 'about:blank'
          ) {
            const resultState = createHash('sha256')
              .update(JSON.stringify([session.page.url(), await frame(session)]))
              .digest('hex');
            report = { result: 'reset', state: 'fresh', errors: [], evidence: { resultState } };
          }
        } else if (
          session &&
          sessions.get(key)?.recipe === recipe &&
          registered &&
          (!claim.replayAction || isDeepStrictEqual(publicAction, claim.replayAction))
        ) {
          const tabId = session.tabId;
          const origin = recipe.origin;

          report = await dispatch(
            session,
            claim,
            registered,
            async (operation, target, state) => {
              const response = await post(runId + '/authorize', {
                ...scope,
                operation,
                consequence: step.id,
                observation: { origin, tabId, target, state, consent: true, manual: false },
              });
              return response.decision === 'allow';
            },
            directory,
            undefined,
            async () => publish(post, session!, claim, recipe.steps[step.id]),
            valid,
          );
        }
      }
      const { nextStepId, evidence, ...observation } = report;
      const event = await post(runId + '/advance', {
        ...scope,
        discovery: claim.discover && session && session.page.url() !== 'about:blank'
          ? await discover(session.page) : undefined,
        tabId: session?.tabId,
        result: report.result,
        observation,
        evidence,
        recipe: report.result === 'passed' && claim.mode === 'assisted' ? publicAction : undefined,
        evidenceRef: report.maskedFrameRef,
        nextStepId,
        fixtureHandles: report.result === 'reset' ? claim.fixtureHandles : undefined,
      });
      if (session) {
        if (recipe && inputsReady && ['ready', 'manual', 'decision'].includes(event.status))
          sessions.set(key, {
            recipe,
            session,
            expires: Date.now() + 150000,
            watch: () =>
              publish(
                post,
                session!,
                claim,
                recipe?.steps[step.id] ?? { action: 'reset', expect: { selector: '', text: '' } },
              ),
          });
        else {
          await session.close();
          sessions.delete(key);
        }
      }
    }
  } finally {
    await browser.close();
  }
}

async function main() {
  const base = process.env.QA_WORKER_API ?? '';
  if (new URL(base).protocol !== 'https:') throw Error('HTTPS required');
  const signal = new AbortController();
  process.once('SIGTERM', () => signal.abort());
  process.once('SIGINT', () => signal.abort());
  await run(
    base,
    process.env.QA_RUNNER_TOKEN ?? '',
    JSON.parse(await readFile('/config/recipes.json', 'utf8')),
    '/evidence',
    signal.signal,
  );
}
if (require.main === module)
  void main().catch(() => {
    console.error('QA worker stopped. Check configuration, storage and API availability.');
    process.exitCode = 1;
  });
