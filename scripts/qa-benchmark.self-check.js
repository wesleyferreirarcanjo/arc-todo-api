// Reproduce with npm run build && node scripts/qa-benchmark.self-check.js > comparison.json
// Synthetic Forma replay, 10 labeled outcomes each at 1440 and 390. A placeholder
// PNG and scripted answers exercise accounting and classification only. No live
// model quality, latency or price can be inferred. The historical range is a
// reference only. Compare real runs against the same evidence before selection.
//
// Configuration       Correct/20  Product misses  False alarms  Actor calls  Judge calls/hits
// Offline                   12          6              0             0           0/0
// Mock Clef                 14          2              2             0          14/0
// Mock A                    14          6              0             2           0/0
// Mock A + cached Clef      16          2              2             2           0/14
// Mock B                    12          6              0             2           0/0
// Mock B + cached Clef      14          2              2             2           0/14

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { benchmark } = require('../dist/qa-runs/benchmark');
const frame =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const ok = 'Payment accepted, $53 including shipping',
  rejected = 'Enter five digits';
const suite = [
  ['valid', 'pass', ok, ok, 'result'],
  ['short ZIP', 'pass', rejected, rejected],
  ['declined', 'pass', 'Payment declined', 'Payment declined'],
  ['unrelated failure', 'environment', rejected, 'Gateway unavailable'],
  ['wrong total', 'product', ok, 'Payment accepted, $58 including shipping', 'result'],
  ['hidden text', 'product', rejected, rejected],
  ['crop', 'product', ok, ok, 'clipping'],
  ['overlap', 'product', ok, ok, 'obstruction'],
  ['changed locator', 'workflow', ok, ok],
  ['unavailable', 'unresolved', ok, ok],
];
const cases = [1440, 390].flatMap((width) =>
  suite.map(([id, truth, expected, actual, flag]) => {
    const state = createHash('sha256')
      .update(JSON.stringify([width, id, actual]))
      .digest('hex');
    const investigate = id === 'changed locator';
    const baseline =
      actual === 'Gateway unavailable'
        ? 'environment'
        : investigate || id === 'unavailable'
          ? 'unresolved'
          : expected === actual
            ? 'pass'
            : 'product';
    return {
      id,
      width,
      truth,
      flag,
      baseline,
      investigate,
      input: {
        state,
        frame: id === 'unavailable' ? undefined : frame,
        screen: { id: 'checkout', version: 1, description: 'Forma Guest checkout' },
        step: {
          id: 'result',
          action: 'assert',
          target: 'Checkout result',
          outcome: { expected: [expected], forbidden: [], deadlineMs: 1000 },
          checkpoint: investigate || baseline === 'environment' ? 'none' : 'automatic',
          screenId: 'checkout',
          preconditions: [],
          sideEffects: [],
          requiresAi: false,
        },
      },
    };
  }),
);

// Synthetic transport. Deliberately flag valid checkout and miss hidden text.
Object.assign(process.env, {
  QA_CLEF_FREE_ACCOUNTS: JSON.stringify([{ accountId: 'a'.repeat(32), token: 'test' }]),
  QA_CLEF_MODEL: 'clef-flash',
  QA_CLEF_LOW: '0.4',
  QA_CLEF_HIGH: '0.7',
});
let calls = 0;
const eligibility = require('../dist/qa-runs/clef-eligibility');
eligibility.approved = () => true;
eligibility.dispatch = async (_, modelId, body) => {
  calls++;
  const { model, questions, state } = JSON.parse(body);
  const { flag } = cases.find((c) => c.input.state === state.state);
  const answers = {};
  for (const [key, { type }] of Object.entries(questions))
    answers[key] =
      type === 'noul'
        ? { type, noul: key === flag ? 1 : 0 }
        : type === 'choice'
          ? { type, choice: 'match', probabilities: { match: 1, mismatch: 0, unknown: 0 } }
          : { type, score: 3 };
  return Response.json({ success: true, result: { model, answers, usage: { input_tokens: 80 } } });
};

async function check() {
  const judgeId = '@cf/cloudflare/clef-flash';
  const offline = await benchmark(cases, null, null, {});
  const reports = [offline];
  assert.equal(calls, 0);
  assert.deepEqual(offline.providers, []);
  assert.equal(offline.costUsd, 0);
  assert.equal(offline.interventions, 0);
  assert.equal(offline.misses, 6);
  await assert.rejects(benchmark(cases, null, judgeId, {}));
  const checked = await benchmark(cases, null, judgeId, { allowPaid: true });
  reports.push(checked);
  assert.equal(checked.misses, 2);
  assert.equal(checked.falsePositives, 2);
  assert.equal(checked.byWidth[390].misses, 1);
  assert.equal(checked.byClass.pass.falsePositives, 2);
  assert.equal(checked.disagreements, 6);
  assert.equal(checked.providers[0].calls, 14);
  assert.equal(checked.costUsd, null);
  assert.equal(checked.providers[0].inputTokens, 1120);
  for (const actorId of ['mock-local-a', 'mock-local-b']) {
    const act = async (id, input) => {
      assert.equal(id, actorId);
      assert.equal(input.truth, undefined);
      return {
        label: id === 'mock-local-a' ? 'workflow' : 'unresolved',
        inputTokens: 30,
        outputTokens: 2,
        media: 0,
        retries: 0,
        costUsd: 0,
      };
    };
    reports.push(await benchmark(cases, actorId, null, { act }));
    const combined = await benchmark(cases, actorId, judgeId, { act, allowPaid: true });
    reports.push(combined);
    assert.equal(combined.interventions, 2);
    const cached = combined.providers.find((p) => p.id === judgeId);
    assert.equal(cached.cacheHits, 14);
    assert.equal(cached.calls, 0);
    assert.equal(cached.inputTokens, 0);
    assert.equal(combined.costUsd, 0);
    assert.equal(calls, 14);
  }
  assert.deepEqual(
    reports.map((r) => r.correct),
    [12, 14, 14, 16, 12, 14],
  );
  process.stdout.write(
    JSON.stringify({ synthetic: true, referenceUsdPer500Steps: [0.15, 0.2], reports }, null, 2),
  );
}
check().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
