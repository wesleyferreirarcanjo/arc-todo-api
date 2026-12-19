const assert = require('node:assert/strict');
const { judge } = require('../dist/qa-runs/clef');
const { diagnose, equivalent } = require('../dist/qa-runs/diagnosis');
const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const screen = {
  id: 'checkout',
  version: 1,
  description: 'Forma Guest checkout, $53 including shipping',
};
const step = {
  id: 'zip',
  action: 'assert',
  target: 'ZIP error',
  outcome: { expected: ['Enter five digits'], forbidden: ['Payment accepted'] },
  result: 'actor-verdict',
};
const hash = 'a'.repeat(64);
let calls = 0,
  defect = 0,
  malformed = false;
process.env.QA_CLEF_ACCOUNT_ID = 'a'.repeat(32);
process.env.QA_CLEF_TOKEN = 'test';
delete process.env.QA_CLEF_FREE_ACCOUNTS;
global.fetch = async (_, options) => {
  calls++;
  const { model, questions, state, images } = JSON.parse(options.body);
  assert.equal(images.length, 1);
  assert(!options.body.includes('actor-verdict'));
  assert.equal(state.expected[0], 'Enter five digits');
  const answers = {};
  for (const [key, { type }] of Object.entries(questions))
    answers[key] =
      type === 'noul'
        ? { type, noul: key === 'clipping' ? defect : 0 }
        : type === 'choice'
          ? {
              type,
              choice: 'match',
              probabilities: { match: 1, mismatch: 0, unknown: 0 },
              confidence: 1,
            }
          : { type, score: 3 };
  if (malformed) delete answers.clipping;
  return Response.json({ success: true, result: { model, answers, usage: { input_tokens: 80 } } });
};
async function check() {
  const { Runner } = require('../dist/qa-runs/runner');
  const { randomUUID } = require('node:crypto');
  const target = { role: 'button', purpose: 'Pay $53', destination: '/pay', selectorHash: hash };
  const proof = {
    revisionId: 'rev',
    before: target,
    after: { ...target, selectorHash: 'b'.repeat(64) },
  };
  assert(equivalent('rev', proof));
  for (const key of ['role', 'purpose', 'destination'])
    assert(!equivalent('rev', { ...proof, after: { ...proof.after, [key]: 'other' } }));
  async function advance(result, errors, clef = true) {
    const attempt = { stepId: step.id, action: step.action };
    const branch = {
      id: 'a',
      stepId: step.id,
      attempts: [attempt],
      retries: 0,
      seq: 1,
      lease: { worker: 'w', id: 'l', until: Date.now() + 10000 },
    };
    const run = {
      id: randomUUID(),
      active: true,
      state: {
        environment: { kind: 'test' },
        branches: [branch],
        cost: 0,
        budgets: { maxCost: 0, maxRetries: 1 },
        revision: {
          id: 'rev',
          draft: {
            screens: [screen],
            steps: [
              { ...step, screenId: screen.id, includeInClef: true },
              { id: 'end', action: 'pass' },
            ],
            edges: [{ from: step.id, to: 'end' }],
          },
        },
        options: { mode: 'assisted', browser: 'remote', strategy: 'strict', clef },
      },
    };
    const db = { transaction: (fn) => fn({ findOne: async () => run, save: async () => {} }) };
    const runner = new Runner(db, null, null, null, { invalidate() {} }, { revoke() {} });
    await runner.advance(run.id, 'a', 1, {
      worker: 'w',
      leaseId: 'l',
      result,
      observation: { result, errors, state: 'actor-verdict' },
      evidence: { resultState: hash, after: png },
    });
    if (branch.status === 'decision') {
      const { Decisions } = require('../dist/qa-runs/decisions');
      const decisions = new Decisions(db, { assertProjectAccess() {} }, { append() {} });
      const id = branch.request.requestId;
      assert.equal(
        (await decisions.answer('p', 'u', id, branch.seq, { action: 'passed' })).status,
        'stale',
      );
      assert.equal(
        (await decisions.answer('p', 'u', id, branch.seq, { action: 'retry' })).status,
        'accepted',
      );
      assert.equal(
        (await decisions.answer('p', 'u', id, branch.seq, { action: 'retry' })).status,
        'stale',
      );
    }
    return branch;
  }
  await advance('passed', [], false);
  assert.equal((await advance('failed', ['unstable'], false)).status, 'ready');
  step.action = 'click';
  assert.equal((await advance('retry', ['unstable'], false)).status, 'uncertain');
  assert.equal((await advance('changed', [], false)).status, 'failed');
  step.action = 'assert';
  assert.equal(calls, 0);
  assert.equal((await advance('passed', [])).stepId, 'end');
  assert.equal((await advance('failed', ['text'])).status, 'failed');
  assert.equal((await advance('uncertain', ['action'])).status, 'uncertain');
  const evaluate = () => judge(png, hash, screen, step);
  assert.equal((await evaluate()).band, 'low');
  await evaluate();
  assert.equal(calls, 1);
  defect = 0.9;
  screen.version++;
  assert.equal((await evaluate()).band, 'high');
  assert.equal((await advance('passed', [])).status, 'failed');
  malformed = true;
  screen.version++;
  assert.equal((await evaluate()).status, 'unavailable');
  assert.equal((await judge(undefined, hash, screen, step)).status, 'unavailable');
  assert.equal(calls, 3);
  const pool = ['b', 'c', 'd'].map(c => ({ accountId: c.repeat(32), token: 'test-' + c }));
  process.env.QA_CLEF_FREE_ACCOUNTS = JSON.stringify(pool);
  const sent = [];
  const respond = global.fetch;
  malformed = false;
  global.fetch = async (url, options) => {
    const entry = pool.find(a => url.includes('/accounts/' + a.accountId + '/'));
    sent.push(entry?.accountId[0]);
    if (!entry || options.headers.Authorization !== 'Bearer ' + entry.token) return Response.error();
    if (sent.length === 2) return new Response(null, { status: 429 });
    return respond(url, options);
  };
  for (const status of ['available', 'unavailable', 'available', 'available', 'available']) {
    screen.version++;
    assert.equal((await evaluate()).status, status);
    if (status === 'available') assert.equal((await evaluate()).cached, true);
  }
  assert.deepEqual(sent, ['b', 'c', 'd', 'b', 'd']);
  for (const config of ['invalid', '[]', JSON.stringify([pool[0], pool[0]])]) {
    process.env.QA_CLEF_FREE_ACCOUNTS = config;
    screen.version++;
    assert.equal((await evaluate()).status, 'unavailable');
  }
  assert.equal(sent.length, 5);
  const classify = (result, errors) =>
    diagnose('zip', { result, errors, action: 'click', strategy: 'strict' }).classification;
  assert.equal(classify('failed', ['text']), 'product');
  assert.equal(classify('changed', []), 'workflow');
  assert.equal(classify('uncertain', ['unstable']), 'unresolved');
}
check().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
