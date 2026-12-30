const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { buildVerificationPlan, verificationCoverage } = require('../dist/tasks/verification-plan');
const { reviewAttempt, reviewStatus } = require('../dist/qa-runs/decisions');

const task = { id: randomUUID(), projectId: randomUUID(), contributions: [],
  testDescription: '- Priority\r\n- Discovery' };
const impact = { commit: 'a'.repeat(40), candidates: [], outcomes: ['priority', 'discovery'].map(key => ({
  key, expected: key, forbidden: 'Hidden', manual: key, features: [], rules: [], contributors: [],
  requirementRevision: '1', checks: [{ kind: 'ux', required: true, rationale: key }],
})) };
const original = buildVerificationPlan(task, impact);
const steps = ['priority', 'inbox', 'reveal', 'end'].map((id, i) => ({
  id, action: ['manual', 'manual', 'click', 'pass'][i], screenId: 'inbox', target: id,
  checkpoint: i < 2 ? 'manual' : 'none', requiresAi: false, preconditions: [], sideEffects: [],
  outcome: { expected: ['visible'], forbidden: ['hidden'], deadlineMs: 100 },
}));
const revision = { projectId: task.projectId, workflowId: randomUUID(), id: randomUUID(), revision: 1,
  draft: { module: 'mail', journey: 'Inbox', entry: 'priority', personaRefs: ['tester'],
    environmentRef: 'local', setupRef: 'demo', mode: 'offline', provenance: 'fixture',
    screens: [{ id: 'inbox', version: 1, description: 'Fictional Inbox' }],
    budgets: { maxSteps: 5, timeoutMs: 5000 }, steps,
    edges: steps.slice(1).map(({ id }, i) => ({ from: steps[i].id, to: id, condition: 'next' })) } };
const bindings = original.outcomes.map(({ id }, i) => ({
  outcomeId: id, key: 'ux', itemId: 'item-' + i, label: i ? 'Discovery' : 'Priority',
  prompt: i ? 'Onde você procuraria as respostas automáticas?' : 'A prioridade está clara?',
  mode: i ? 'interact' : 'observe', hints: i ? 'hidden' : 'allowed',
  answers: ['confirmed', 'issue'], evidence: ['before'],
  checkpoint: { workflowId: revision.workflowId, revisionId: revision.id, branchId: 'main',
    persona: 'tester', environment: 'local', build: impact.commit, fixtureRevision: '1',
    stepId: steps[i].id, expectedState: 'before-' + steps[i].id },
}));
const checkpoints = bindings.map(({ checkpoint }) => ({ ...checkpoint, revision, authorized: true, reviewed: true }));
const build = (changes = {}, source = task) => buildVerificationPlan(source, {
  ...impact, review: { bindings, checkpoints, ...changes },
});
const plan = JSON.parse(JSON.stringify(build()));
assert.equal(plan.review?.status, 'ready');
assert.equal(verificationCoverage(plan, []).complete, false);
const [priority, discovery] = plan.review.decisions;
assert.notEqual(priority.decisionId, discovery.decisionId);
assert.equal(discovery.checkpoint.stepId, 'inbox');
assert.equal(discovery.hints, 'hidden');
assert.deepEqual(plan.humanPrompts.map(p => p.prompt), bindings.map(b => b.prompt));
const proposals = bindings.map(({ prompt, mode }, i) => ({
  key: impact.outcomes[i].key, expected: impact.outcomes[i].expected, forbidden: 'Hidden',
  manual: bindings[i].label, reviewIntent: { mode, prompt },
}));
const draft = input => buildVerificationPlan(task, { ...impact, review: { bindings, checkpoints } }, input);
assert.deepEqual(draft(proposals).review, plan.review);
assert.deepEqual(draft(proposals).outcomes[1].reviewIntent, proposals[1].reviewIntent);
for (const reviewIntent of [{ mode: 'none' }, { mode: 'observe', prompt: 'Is the first row clear?' }]) {
  const changed = draft([{ ...proposals[0], reviewIntent }]);
  assert.equal(changed.review.status, 'blocked');
  assert.deepEqual(changed.humanPrompts, []);
}
for (const prompt of ['One? Two?', '#selector?', 'Answer → Yes?', 'Open https://demo.test?', 'No question'])
  assert.throws(() => draft([{ ...proposals[0], reviewIntent: { mode: 'interact', prompt } }]));
const technical = buildVerificationPlan(task, { ...impact, outcomes: [] }, [{
  key: 'page', expected: 'More rows', forbidden: 'Duplicates', manual: 'Read page two', reviewIntent: { mode: 'none' },
}]);
assert.equal(verificationCoverage(technical, []).complete, false);
assert.equal(technical.review, undefined);
assert.equal(buildVerificationPlan(task, impact, proposals).review.status, 'missing');
const moved = build({ bindings: bindings.map((b, i) => ({ ...b, itemId: 'item-' + (1 - i) })) },
  { ...task, testDescription: '- Discovery\n- Priority' });
assert.deepEqual(moved.review.decisions.map(d => d.fingerprint), [priority.fingerprint, discovery.fingerprint]);
assert.equal(build({}, { ...task, testDescription: '- Changed\n- Discovery' }).review.status, 'blocked');
const unreachable = structuredClone(checkpoints);
unreachable[0].revision.draft.edges = [];
assert.equal(build({ checkpoints: unreachable }).review.status, 'blocked');
assert.equal(buildVerificationPlan(task, { ...impact, commit: 'b'.repeat(40),
  review: { bindings, checkpoints } }).review.status, 'blocked');
const current = { ...priority.checkpoint, stateRef: priority.checkpoint.expectedState, runId: randomUUID(), seq: 1 };
const reply = { attempt: reviewAttempt(priority, current), result: 'confirmed', evidence: { before: 'masked:1' } };
assert.equal(reviewStatus(priority, current), 'pending');
assert.equal(reviewStatus(priority, current, reply), 'resolved');
const second = { ...current, ...discovery.checkpoint, stateRef: 'before-inbox', seq: 2 };
assert.equal(reviewStatus(discovery, second, { ...reply, attempt: reviewAttempt(discovery, second) }), 'resolved');
assert.equal(reviewStatus(priority, current, { ...reply, result: 'change' }), 'pending');
assert.equal(reviewStatus(priority, { ...current, stateRef: 'changed' }), 'blocked');
assert.equal(reviewStatus(discovery, { ...current, ...discovery.checkpoint, stateRef: 'before-inbox' }, reply), 'pending');
assert.equal(reviewStatus(priority, current, { ...reply, evidence: {} }), 'pending');
for (const change of [{ seq: 2 }, { runId: randomUUID() }, { build: 'old' }, { stateRef: 'changed' }, { fixtureRevision: '2' }])
  assert.notEqual(reviewStatus(priority, { ...current, ...change }, reply), 'resolved');
assert.equal(build({ bindings: [...bindings, bindings[0]] }).review.status, 'blocked');
assert.equal(build({ bindings: bindings.slice(1) }).review.status, 'blocked');
assert.equal(build({ checkpoints: [...checkpoints, checkpoints[0]] }).review.status, 'blocked');
for (const change of [{ authorized: false }, { reviewed: false }, { revisionId: randomUUID() }, { persona: 'guest' }])
  assert.equal(build({ checkpoints: [{ ...checkpoints[0], ...change }, checkpoints[1]] }).review.status, 'blocked');
const explore = { ...bindings[1], mode: 'explore', maxSteps: 3 };
const changed = build({ bindings: [bindings[0], explore] }).review.decisions;
assert.deepEqual(changed[0], priority);
assert.equal(changed[1].decisionId, discovery.decisionId);
assert.notEqual(changed[1].fingerprint, discovery.fingerprint);
assert.equal(build({ bindings: [bindings[0], { ...explore, maxSteps: 6 }] }).review.status, 'blocked');
const automated = { ...impact, review: { bindings: [], checkpoints: [] },
  outcomes: impact.outcomes.map(o => ({ ...o, checks: [{ kind: 'journey', required: true, rationale: 'automatic' }] })) };
for (const testDescription of ['', 'ordinary text', ' [arc:human-review=none:v1] ']) {
  const p = buildVerificationPlan({ ...task, testDescription }, automated);
  assert.equal(p.review.status, testDescription.includes('[arc:') ? 'none' : 'missing');
  assert.deepEqual(p.humanPrompts, []);
  assert.equal(verificationCoverage(p, []).complete, false);
}
assert.equal(original.review, undefined);

// Rebuild the saved JSON snapshot through the same inventory and family read as the API.
async function roundTrip() {
  const { taskVerification } = require('../dist/tasks/verification-plan');
  const ownerId = randomUUID();
  const { id, projectId } = task;
  const row = { id, parent: null, status: 'todo', testDescription: task.testDescription };
  const snapshot = {
    project: { id: projectId, acronym: 'demo', ownerId, active: true, approved: true },
    protection: { approved: true, projectId: randomUUID(), roots: { 1: randomUUID(), 79: randomUUID() } },
    snapshotAt: new Date().toISOString(), candidateIds: [id],
    tasks: [{ id, projectId, ownerId, originProjectId: projectId, producerTaskId: null, parentTaskId: null,
      childIds: [], relevant: true, activity: 'idle', status: row.status, isBug: false, archivedInCycleId: null }],
  };
  const inventory = { read: async () => ({ snapshot, version: '1', planning: { ...impact, review: { bindings, checkpoints } } }) };
  let saved;
  const tx = { query: async (sql, args) => {
    if (sql.includes('FROM projects')) return [{ acronym: 'demo', policy: { mode: 'assisted', stopped: false } }];
    if (sql.includes('FROM tasks')) return [row];
    if (sql.includes('FROM verification_plans')) return saved ? [saved] : [];
    assert.match(sql, /INSERT INTO verification_plans/);
    assert.equal(saved, undefined);
    saved = { revision: args[2], authored: JSON.parse(args[4]), snapshot: structuredClone(args[5]) };
  } };
  const read = write => taskVerification(tx, inventory, projectId, ownerId, id, write);
  await read({ verificationPlanVersion: 1 });
  assert.deepEqual(saved.snapshot.review, plan.review);
  assert.equal((await read()).verificationCoverage.saved, true);
  row.testDescription = '';
  const stale = await read();
  assert.equal(stale.verificationPlan.review.status, 'missing');
  assert.equal(stale.verificationCoverage.saved, false);
  assert.equal(stale.verificationCoverage.complete, false);
}
roundTrip().catch(error => { console.error(error); process.exitCode = 1; });
