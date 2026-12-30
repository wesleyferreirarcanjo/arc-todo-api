// Build both API checkouts. Set PILOT_PRIOR_API and PILOT_EXTENSION to local source directories.
// Run node scripts/verification-pilot.js > evidence.json. No existing DB, profile or network service.
const assert = require('node:assert/strict');
const { randomUUID: id, createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { chromium } = require('playwright');
const { withTransition } = require('./verification-1-3.self-check');
const { VerificationPolicy } = require('../dist/qa-runs/verification-policy');
const { Runner } = require('../dist/qa-runs/runner');
const { compareShadow } = require('../dist/qa-runs/reporting');
const { taskVerification, classicInstructions, buildVerificationPlan } = require('../dist/tasks/verification-plan');
const { decideTransition } = require('../dist/tasks/verification-transition');
const { evaluateEligibility } = require('../dist/tasks/verification-eligibility');
const { runVolume } = require('../dist/qa-worker/volume-profile');
const { ServiceUnavailableException } = require('@nestjs/common');

const hash = data => createHash('sha256').update(data).digest('hex');
const elapsed = start => Math.round(performance.now() - start);

function validate(report, before, after) {
  assert.deepEqual(after, before, 'Excluded fixtures changed');
  assert.equal(report.compared, 1);
  assert.equal(report.agreement, 1);
  assert.equal(report.untestedBranches.length, 0);
  assert.equal(report.unresolved + report.falseAlarms + report.missedDefects, 0);
  assert.ok(report.results[0].checks[0].after, 'Missing observation');
}
module.exports = { validate };

function revision(root) {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const top = git('rev-parse', '--show-toplevel');
  assert.ok(top);
  assert.equal(git('diff', '--name-only', 'HEAD', '--', 'src', 'package-lock.json'), '');
  return git('rev-parse', 'HEAD');
}

// Render the actual side panel. Only the extension transport, map and private inbox are fixtures.
async function panel(extension) {
  const { build } = require(resolve(extension, 'node_modules/esbuild'));
  const bundle = await build({ write: false, bundle: true, jsx: 'automatic', loader: { '.css': 'text' },
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'isolated-tab', setup(api) {
      api.onResolve({ filter: /^webextension-polyfill$/ }, () => ({ path: 'tab', namespace: 'pilot' }));
      api.onLoad({ filter: /.*/, namespace: 'pilot' }, () => ({
        contents: 'export default { scripting: { executeScript: async ({func,args}) => [{result:await func(...args)}] } }',
      }));
    } }],
    stdin: { resolveDir: extension, loader: 'tsx', contents: `
      import { createRoot } from 'react-dom/client';
      import { ProductTour } from './src/sidepanel/ProductTour';
      const url = location.href, map = url.split('?')[0], reader = 'guest';
      const marker = document.querySelector('aside');
      marker.dataset.arcTour = new URL(url).searchParams.get('tour');
      marker.dataset.reader = reader;
      marker.addEventListener('arc-tour-read', e => marker.dispatchEvent(
        new CustomEvent(e.detail, {detail: JSON.stringify(window.lesson)})));
      const deps = { sessionGet: async keys => Object.fromEntries(keys.map(k => [k,'fixture'])),
        fetch: async (path, init) => {
          window.ideas.push({path, body:JSON.parse(init.body)});
          return new Response('{}');
        }};
      createRoot(document.querySelector('main')).render(<ProductTour deps={deps}
        link={{url, reader, tabId:1, map, manual:map}} exit={() => {}} />);
    ` } });
  return bundle.outputFiles[0].text;
}

async function browserFixture(browser, bundle, result) {
  const url = 'http://localhost:5173/organizations/o/projects/p/product/shop?tour=' + id();
  const page = await browser.newPage({ viewport: { width: 380, height: 800 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(4500);
  const lesson = { version: '1', title: 'Checkout', role: 'guest', purpose: 'Inspect order status.',
    steps: [{ action: 'Inspect', result }], changes: [] };
  await page.route('**/*', route => route.request().url() === url
    ? route.fulfill({ contentType: 'text/html', body: '<aside></aside><main></main>' }) : route.abort());
  await page.goto(url);
  await page.evaluate(lesson => { Object.assign(window, { lesson, ideas: [] }); }, lesson);
  await page.addScriptTag({ content: bundle });
  const click = name => page.getByRole('button', { name, exact: true }).click();
  return { page, click };
}

async function reference(browser, bundle, seed, inspect) {
  const start = performance.now();
  const { page, click } = await browserFixture(browser, bundle, seed);
  try {
    await click('Perguntar');
    await page.locator('summary').nth(1).click();
    const value = await page.locator('details').nth(1).locator('p:visible').innerText();
    const observation = { elapsedMs: elapsed(start), verdict: value === 'ready' ? 'pass' : 'fail', steps: 2 };
    assert.equal(value, seed);
    if (inspect) {
      await click('Retomar guia');
      await click('Anotar ideia');
      await page.locator('#idea-note').fill('Show order time');
      await click('Salvar ideia');
      await page.getByText('Ideia salva', { exact: false }).waitFor();
      const ideas = await page.evaluate(() => window.ideas);
      assert.equal(ideas.length, 1);
      assert.equal(ideas[0].path, 'fixture/projects/p/product-ideas/shop');
      assert.equal(ideas[0].body.note, 'Show order time');
      assert.equal(ideas[0].body.step, 0);
      inspect.ideaCount = ideas.length;
      inspect.explanation = value;
    }
    return observation;
  } finally { await page.close(); }
}

async function observe(browser, bundle, seed) {
  const start = performance.now();
  const { page, click } = await browserFixture(browser, bundle, seed);
  try {
    await click('Demonstrar');
    await page.locator('.tour-step strong').waitFor();
    const observed = await page.locator('.tour-step p').innerText();
    const frame = await page.screenshot();
    assert.ok(frame.length);
    return { observed, elapsedMs: elapsed(start), frame };
  } finally { await page.close(); }
}

async function exercise(context, browser, bundle, seed, ui) {
  const { db, repo, tasks, change, planning, transition, completion, visit, inventory, child, initial } = context;
  const { projectId, taskId, actorId } = change;
  const legacy = initial[1].task_id;
  const task = key => repo('Task').findOneByOrFail({ id: key });
  const access = { ...tasks.projectAccessService, assertAdmin: async user => assert.equal(user, actorId) };
  const policy = new VerificationPolicy(db, access, inventory, tasks.config);
  await db.query(`CREATE TABLE verification_policy_audit(project_id uuid, request_id uuid,
    actor_id uuid, policy jsonb, PRIMARY KEY (project_id, request_id))`);
  const classic = { mode: 'classic', epoch: 0, stopped: false };
  await repo('Project').update(projectId, { verificationPolicy: classic });
  await repo('Task').update(child, { status: 'dev_test' });
  await repo('Task').update(legacy, { testDescription: '## O que verificar\r\n- Inspect order  \r\n- Unresolved history\r\n',
    qaChecklistState: { checkedItemIds: ['item-0'], buggedItemIds: ['item-1'], buggedItemNotes: { 'item-1': ['retry'] } } });

  // Only synthetic identity records cross the exclusion boundary. A detail read outside
  // the selected legacy family fails immediately, even if it would leave no mutation.
  const { snapshot } = await inventory.read(db.manager);
  const base = snapshot.tasks.find(t => t.id === legacy);
  const controls = [{ id: 'x' }, { id: 'y' }, { parentTaskId: 'x' }, { producerTaskId: 'y' },
    { activity: 'job' }, { activity: 'agent' }, { activity: 'queue' }, { ownerId: null }, { relevant: false }]
    .map(patch => ({ ...base, id: id(), ...patch }));
  const beforeControls = structuredClone(controls);
  snapshot.tasks.push(...controls);
  snapshot.candidateIds = [legacy, ...controls.map(t => t.id)];
  const inactive = evaluateEligibility({ ...snapshot, project: { ...snapshot.project, active: false } });
  assert.deepEqual(inactive.eligibleIds, []);
  let reads = 0;
  inventory.upgradeOwner = async (_, p, u) => p === projectId && u === actorId;
  inventory.upgradeScope = async () => ({ snapshot, family: async key => {
    reads++;
    assert.equal(key, legacy);
    const row = await task(key);
    return { familyVersion: '1', queueVersion: '1', contributions: [], planning, links: { 'item-0': ['check'] },
      before: { id: key, title: row.title, testDescription: row.testDescription, qaChecklistState: row.qaChecklistState,
        historyIds: [], evidenceIds: [], queue: await repo('QaQueueItem').findBy({ taskId: key }) } };
  } });
  const build = hash(bundle + seed).slice(0, 40);
  const target = planning.outcomes[0].checks[0];
  planning.outcomes[0].checks = [target];
  planning.outcomes[0].contributors = [];
  transition.reviews = [];
  planning.visits = [];
  transition.results = [];
  planning.commit = change.build = completion.build = transition.build = visit.buildRef = visit.currentBuild = build;
  const revisionId = '21a42f1b-6c9e-459e-8561-ac4bc368abe8';
  for (const item of [target, planning.candidates[0], visit]) Object.assign(item, { revisionId, build });
  await repo('QaEnvironment').update(target.environment, { deployedBuild: build });
  const preview = await policy.previewUpgrade(projectId, actorId, {});
  assert.equal(preview.eligible.length, 1);
  const mapping = preview.eligible[0].cases.map(c => c.kind);
  assert.deepEqual(mapping, ['existing', 'ambiguous']);
  assert.equal(preview.excluded.length, controls.length);
  assert.equal(reads, 1);

  const read = inventory.read;
  let binding;
  inventory.read = async (...args) => {
    assert.equal(args[1], projectId);
    assert.equal(args[3], taskId);
    return { ...await read(...args), repository: 'fixture', shadow: binding };
  };
  const mode = async (mode, stopped = false) => {
    const receipt = await policy.change(projectId, actorId, { mode, stopped, expectedEpoch: change.epoch,
      taskId, requestId: id() });
    transition.epoch = change.epoch = receipt.epoch;
    return receipt;
  };
  change.epoch = 0;
  await mode('assisted');
  const { verificationPlan: plan } = await db.transaction(tx =>
    taskVerification(tx, inventory, projectId, actorId, taskId, { verificationOutcomes: [] }));
  assert.deepEqual(plan.humanPrompts, []);
  change.planRevision = completion.planRevision = transition.planRevision = plan.revision;
  visit.fingerprint = plan.outcomes[0].checks[0].fingerprint;
  await repo('Task').update(taskId, { testDescription: classicInstructions(null, plan) });
  const image = async () => {
    const old = await task(legacy), current = await task(taskId);
    return { status: current.status, qa: hash(current.testDescription), legacy: hash(old.testDescription),
      checklist: old.qaChecklistState, queue: (await context.queue()).map(row =>
        [row.task_id === legacy ? 'legacy' : 'new', row.position]) };
  };
  const before = await image();
  const scope = { planRevision: plan.revision, environment: target.environment, build, dataVersion: 'one' };
  const pin = { projectId, id: revisionId, workflowId: target.workflowId, draft: {
    environmentRef: scope.environment, personaRefs: ['guest'], steps: [{ id: 'check', action: 'assert',
      sideEffects: [], outcome: { expected: ['ready'], forbidden: ['broken'] } }] } };
  const revisions = { resolve: async (p, u, ids) => {
    assert.deepEqual([p, u, ids], [projectId, actorId, [revisionId]]);
    return [structuredClone(pin)];
  } };
  const runner = new Runner(db, access, revisions, null, null, null, null, null, policy);
  const shadow = () => runner.shadow(projectId, actorId, taskId, scope);
  const baseline = await reference(browser, bundle, seed, ui);
  const manual = [{ ...scope, ...baseline, outcomeId: plan.outcomes[0].id }];
  const proof = new Map();
  let unavailable = true;
  binding = { ...scope, observe: async identity => {
    if (unavailable) throw new ServiceUnavailableException();
    const { frame, ...sample } = await observe(browser, bundle, seed);
    proof.set(visit.after, frame);
    return { ...identity, ...sample, after: visit.after };
  } };
  const outage = compareShadow(await shadow(), manual).results[0];
  assert.equal(outage.verdict, 'unresolved');
  assert.equal(outage.checks[0].classification, 'environment');
  unavailable = false;
  const handle = await shadow();
  const comparison = compareShadow(handle, manual);
  validate(comparison, beforeControls, controls);
  assert.throws(() => validate(compareShadow(handle, []), beforeControls, controls));
  assert.throws(() => validate(comparison, beforeControls, controls.slice(1)));
  await assert.rejects(runner.shadow(projectId, actorId, taskId, { ...scope, build: 'stale' }));
  assert.deepEqual(await image(), before);
  const { observed, classification, after: ref, elapsedMs } = comparison.results[0].checks[0];
  const frame = proof.get(ref);
  assert.ok(frame?.length);
  const digest = hash(frame);
  await repo('TaskEvidence').update(ref, { objectKey: digest, sizeBytes: String(frame.length) });
  const failed = classification === 'product';
  assert.equal(failed, seed === 'broken');
  const status = failed ? 'failed' : 'passed';
  transition.results = [{ fingerprint: visit.fingerprint, observed, classification }];
  change.runId = completion.runId = transition.runId = handle.id;
  Object.assign(visit, { runId: handle.id, status, outcome: status, errors: failed ? ['text'] : [] });
  planning.visits = [visit];
  await repo('Task').update(child, { status: 'done' });
  const decide = () => tasks.decideTransition({ ...change, decisionId: id() });
  visit.persona = 'wrong';
  const mismatch = await decide();
  assert.equal(mismatch.action, 'hold');
  assert.equal(mismatch.recommendation, undefined);
  visit.persona = target.persona;
  visit.after = id();
  assert.equal((await decide()).reason, 'evidence');
  visit.after = ref;
  const assisted = await decide();
  assert.equal(assisted.action, 'hold');
  assert.equal(assisted.recommendation, failed ? 'finding' : 'complete');
  assert.deepEqual(await image(), before);

  if (ui) {
    // Require both judgments on a separate review plan. Never manufacture reviewer consent.
    const impact = structuredClone(planning);
    for (const kind of ['design', 'ux'])
      impact.outcomes[0].checks.push({ kind, required: true, rationale: 'Review order status ' + kind });
    const review = buildVerificationPlan({ projectId, id: taskId, contributions: plan.contributions }, impact);
    const reviews = review.outcomes[0].checks.filter(c => c.state === 'human')
      .map(c => ({ fingerprint: c.fingerprint, reviewerId: actorId, exceptionId: id() }));
    const approval = { ...transition, planRevision: review.revision, reviews };
    const judge = () => db.transaction(tx => decideTransition(tx, review, impact.visits, approval,
      { ...completion, planRevision: review.revision }, change.epoch, change.version));
    const request = await judge();
    assert.equal(request.action, 'review');
    assert.equal(request.pending.length, 2);
    reviews[0].answer = { actorId: id(), result: 'confirmed', evidenceId: ref };
    const rejected = await judge();
    assert.equal(rejected.reason, 'human-decision');
    ui.review = { pending: review.humanPrompts.map(p => p.kind), wrongReviewer: rejected.reason };
  }

  // Switch while the synthetic family is open, then finish the child as required by the journal.
  await repo('Task').update(child, { status: 'dev_test' });
  await mode('automated');
  await repo('Task').update(child, { status: 'done' });
  const automated = await tasks.decideTransition(change);
  assert.equal(automated.action, assisted.recommendation);
  const released = await image();
  if (failed) {
    assert.equal((await task(automated.reportId)).isBug, true);
    assert.notEqual(released.status, 'done');
  } else assert.equal(released.status, 'done');
  const stop = await mode('automated', true);
  if (!failed) {
    const reversal = await policy.recovery(projectId, actorId, { expectedEpoch: stop.epoch,
      decisionId: change.decisionId, confirm: true });
    assert.equal(reversal.outcome, 'reversed');
  }
  const restored = await mode('classic');
  const after = await image();
  assert.deepEqual(after, before);
  assert.equal(restored.mode, 'classic');
  assert.deepEqual(controls, beforeControls);
  return { build, revisionId, seed, mapping, excluded: preview.excluded.map(e => e.reason).sort(), inactive: inactive.exclusions.length,
    before, released, after, restored, outage: outage.verdict, mismatch: mismatch.reason, reference: baseline,
    shadow: { observed, classification, elapsedMs, digest }, assisted: assisted.recommendation,
    automated: automated.action, compared: comparison.compared, falsePasses: comparison.missedDefects,
    falseFailures: comparison.falseAlarms, disagreements: comparison.compared - comparison.agreement,
    untested: comparison.untestedBranches.length, potentiallyAvoidedSteps: comparison.avoidedSteps };
}



async function capacity(browser, bundle) {
  const runId = id();
  const rows = [];
  const report = await runVolume({ revision: 'one', seed: 7, sizes: [10], concurrency: 2, rounds: 1,
    budgets: { p95Ms: 5000, p99Ms: 5000, errorRate: 0, memoryGrowth: 1e8, recoveryMs: 5000, minRps: 0 } },
  { runId, revision: 'one', kind: 'test', isolated: true, synthetic: true, build: hash(bundle),
    limits: { workers: 2, requests: 1, cost: 1, storage: 10, memory: 2 ** 31, durationMs: 10000 },
    signal: new AbortController().signal,
    async journey({ size, row, seed, hotRows }) {
      for (let i = 0; i < size; i++) rows.push(row(i));
      const result = await observe(browser, bundle, 'ready');
      return { metrics: { runId, memory: process.memoryUsage().rss, storage: rows.length, saturated: rows.length > size },
        observer: { runId, error: result.observed !== 'ready' }, browser: !!result.frame.length,
        pagination: rows.slice(3, 6)[0].id === seed + 3, persistence: rows.length === size,
        search: rows.filter(r => r.hot).length === hotRows };
    },
    async cleanup() { rows.length = 0; return rows.length === 0; },
  });
  assert.equal(report.stop, 'capacity');
  assert.equal(report.results[0].count, 1);
  assert.equal(report.results[0].correct, true);
  assert.equal(report.verdict, 'inconclusive');
  assert.ok(report.cleaned);
  return { stop: report.stop, samples: report.results[0].count, verdict: report.verdict, cleaned: report.cleaned };
}

async function pilot() {
  const { PILOT_EXTENSION: extension, PILOT_PRIOR_API: prior } = process.env;
  assert.ok(extension && prior, 'Set PILOT_EXTENSION and PILOT_PRIOR_API to local, built checkouts');
  const revisions = { api: revision(resolve(__dirname, '..')), extension: revision(extension), prior: revision(prior),
    script: hash(readFileSync(__filename)) };
  assert.equal(revisions.prior, '5d63c901d8115dec784a1a76783d4e7675e0283a');
  assert.equal(revisions.extension, '8409d8921c25ee0a5fb5769dc7009512a2b80787');
  const bundle = await panel(resolve(extension));
  const browser = await chromium.launch();
  const ui = {}, matrix = [];
  let volume;
  try {
    for (const seed of ['ready', 'broken'])
      matrix.push(await withTransition(c => exercise(c, browser, bundle, seed, seed === 'ready' ? ui : undefined)));
    volume = await capacity(browser, bundle);
  } finally { await browser.close(); }
  const checks = [];
  const scenarios = { '2-1': 'Git revision reuse and stale pin rejection',
    '5-1': 'Guided review role, stale screen and answer guards',
    '6-2': 'Interrupted job, prior reader, late publication, human conflict and uncertain write' };
  for (const name of ['2-1', '5-1', '6-2']) {
    execFileSync(process.execPath, [resolve(__dirname, 'verification-' + name + '.self-check.js'),
      ...(name === '6-2' ? [resolve(prior)] : [])], { windowsHide: true, timeout: 120000 });
    checks.push({ name, scenario: scenarios[name], exit: 0 });
  }
  const { parseQaChecklistItems } = require('../dist/tasks/task-qa-checklist.util');
  const counts = ['\n', '\r\n'].map(separator => parseQaChecklistItems(
    ['## O que verificar', '- Inspect order  ', '- Unresolved history', ''].join(separator)).length);
  const gaps = ['Scripted browser reference only. Human verdict, design approval and actual saved labor unmeasured.',
    'Synthetic inventory, pin resolver, outage and private inbox. No installed extension, live provider or production bindings.'];
  if (counts[0] !== counts[1]) gaps.push('CRLF history fails to map. Hold migration.');
  return { observedAt: new Date().toISOString(), revisions, browser: browser.version(), ui, matrix, volume,
    legacyItems: { lf: counts[0], crlf: counts[1] }, checks, gaps, recommendation: 'HOLD' };
}

if (require.main === module) pilot().then(report => process.stdout.write(JSON.stringify(report, null, 2) + '\n'))
  .catch(error => { console.error(error); process.exitCode = 1; });
