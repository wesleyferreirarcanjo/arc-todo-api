const assert = require('node:assert/strict');
let { judge } = require('../dist/qa-runs/clef');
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
    const db = { query: store.query.bind(store), transaction: (fn) => fn({ findOne: async () => run, save: async () => {} }) };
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
  const evaluate = () => judge(png, hash, screen, step, undefined, store);
  const store = {
    until: 0,
    async query(sql, params) {
      assert(!JSON.stringify(params).includes('test-token'));
      if (sql.startsWith('INSERT INTO qa_clef_daily')) {
        if (this.busy) return [];
        this.busy = true;
        return [{ day: new Date().toISOString().slice(0, 10) }];
      }
      if (sql.startsWith('UPDATE qa_clef_daily')) {
        this.busy = false;
        return;
      }
      if (sql.startsWith('INSERT')) {
        if (this.until > Date.now()) return [];
        this.until = Infinity;
        return [{ account: params[0] }];
      }
      this.until = params[1] === 'infinity' ? Infinity : Date.parse(params[1]);
    },
  };
  await advance('passed', [], false);
  assert.equal((await advance('failed', ['unstable'], false)).status, 'ready');
  step.action = 'click';
  assert.equal((await advance('retry', ['unstable'], false)).status, 'uncertain');
  assert.equal((await advance('changed', [], false)).status, 'failed');
  step.action = 'assert';
  assert.equal(calls, 0);
  assert.equal((await evaluate()).status, 'unavailable', 'legacy credentials must be ignored');
  const pool = [{ accountId: 'b'.repeat(32), token: 'test-token' }];
  process.env.QA_CLEF_FREE_ACCOUNTS = JSON.stringify(pool);
  assert.equal((await evaluate()).status, 'unavailable', 'unapproved account');
  const eligibility = require('../dist/qa-runs/clef-eligibility');
  const slot2 = '493dcb0458841d9b3fadec74884c0859517dd4d9cfe2e72775dbc97dad86ca79';
  const slot3 = '70fd073f2cc88f14680e2167c903d6fba9856ab8e5a11082e4c9fea311bf226d';
  const slot4 = 'ac88807f510015f19be47be010bbf5b057258a5d22d7499dc719fc4a0321da3f';
  const slot5 = 'e36e3e80dd72e00d4dc57502eab10f00e077e5e704ec2c4d3d089bc0a5646bdf';
  const slot6 = '7c664fc61c5194822df3a7b1d0f906fe7f8becca0e4fbb097a8124b9e3672e4a';
  const explicitFree = {
    success: true, result_info: { page: 1, total_pages: 1, count: 1, total_count: 1, next_page: false },
    result: [{ rate_plan: { id: 'free', public_name: 'Workers Free' }, state: 'Provisioned', price: 0 }],
  };
  assert(!eligibility.workersFree(slot3, explicitFree), 'slot 3 must stay excluded even on Free');
  const subscriptions = [
    ['prod_cloudflare', 'free', 'zone', 'Cloudflare Free Plan'],
    ['prod_r2', 'r2_paid', 'account', 'R2 Paid'],
    ['beta_analytics_engine_api', 'beta_analytics_engine_api', 'account', 'Beta Analytics Engine API'],
  ].map(([name, id, scope, public_name]) => ({
    product: { name }, rate_plan: { id, scope, public_name, is_contract: false, externally_managed: false },
    state: 'Paid', price: 0,
  }));
  const snapshot = {
    success: true, result: subscriptions,
    result_info: { page: 1, total_pages: 1, count: 3, total_count: 3, next_page: false },
  };
  assert(eligibility.workersFree(slot2, snapshot));
  const four = {
    ...snapshot, result: ['a','b','c'].map(c => ({ ...subscriptions[0], id: c.repeat(32) })),
  };
  const teams = {
    ...subscriptions[1], product: { name: 'prod_teams' },
    rate_plan: { ...subscriptions[1].rate_plan, id: 'teams_free', public_name: 'Teams Free Base' },
  };
  const five = {
    ...snapshot, result: [teams], result_info: { ...snapshot.result_info, count: 1, total_count: 1 },
  };
  for (const [key, proof] of [[slot4, four], [slot5, five]]) {
    assert(eligibility.workersFree(key, proof));
    assert(!eligibility.workersFree(slot3, proof));
    assert(!eligibility.workersFree(key, { ...proof, result_info: { ...proof.result_info, next_page: true } }));
    const paid = { ...teams, rate_plan: { ...teams.rate_plan, id: 'workers_paid' } };
    assert(!eligibility.workersFree(key, { ...proof, result: [paid, ...proof.result.slice(1)] }));
  }
  assert(!eligibility.workersFree(slot4, { ...four, result: Array(3).fill(four.result[0]) }));
  assert(!eligibility.workersFree(slot4, five));
  assert(!eligibility.workersFree(slot5, four));
  const six = {
    success: true, result: [subscriptions[1], subscriptions[0]],
    result_info: { ...snapshot.result_info, count: 2, total_count: 2 },
  };
  assert(eligibility.workersFree(slot6, six));
  assert(!eligibility.workersFree(slot6, snapshot));
  assert(!eligibility.workersFree(slot2, six));
  assert(!eligibility.workersFree(slot3, six));
  assert(!eligibility.workersFree(slot3, {
    success: true, result: [], result_info: { page: 1, per_page: 25, next_page: false },
  }));
  assert(!eligibility.workersFree(slot6, {
    ...six, result: [subscriptions[0], { ...subscriptions[1], rate_plan: { id: 'workers_paid' } }],
  }));
  assert(!eligibility.workersFree('another account', snapshot));
  for (const result of [
    subscriptions.slice(0, 1), [subscriptions[0], subscriptions[1], subscriptions[1]],
    [...subscriptions, { product: { name: 'workers' } }],
    [{ ...subscriptions[0], rate_plan: { id: 'workers_paid' } }, ...subscriptions.slice(1)],
  ]) assert(!eligibility.workersFree(slot2, { ...snapshot, result }));
  for (const partial of [{ next_page: true }, { total_count: 4 }, { page: 2 }, { total_pages: 2 }])
    assert(!eligibility.workersFree(slot2, { ...snapshot, result_info: { ...snapshot.result_info, ...partial } }));
  assert(!eligibility.workersFree(slot2, { ...snapshot, result_info: undefined }));
  eligibility.approved = () => true;
  const respond = global.fetch;
  let plan = 'paid', status = 200, checks = 0;
  global.fetch = async (url, options) => {
    if (options.method === 'POST') {
      if (status !== 200) {
        calls++;
        return new Response(null, { status, headers: { 'Retry-After': '172800' } });
      }
      return respond(url, options);
    }
    checks++;
    if (plan === 'offline') throw new Error('provider unavailable');
    if (url.endsWith('/verify')) return Response.json({ success: true, result: { status: 'active' } });
    assert(url.endsWith('/subscriptions'));
    if (plan === 'forbidden') return new Response(null, { status: 403 });
    return Response.json({
      ...explicitFree, result: plan === 'missing' ? [] : [{
        ...explicitFree.result[0], rate_plan: { id: plan, public_name: 'Workers Free' },
      }],
    });
  };
  for (plan of ['paid', 'missing', 'offline']) {
    assert.equal((await evaluate()).status, 'unavailable');
    assert.equal(calls, 0);
  }
  plan = 'forbidden';
  assert.equal((await evaluate()).status, 'unavailable');
  assert.equal(store.until, Infinity);
  assert.equal(calls, 0);
  store.until = 0;
  plan = 'free';
  assert.equal((await advance('passed', [])).stepId, 'end');
  assert.equal((await advance('failed', ['text'])).status, 'failed');
  assert.equal((await advance('uncertain', ['action'])).status, 'uncertain');
  const before = checks;
  assert.equal((await evaluate()).band, 'low');
  assert.equal((await evaluate()).cached, true);
  delete process.env.QA_CLEF_FREE_ACCOUNTS;
  assert.equal((await evaluate()).status, 'unavailable', 'rollback disables cached results');
  process.env.QA_CLEF_FREE_ACCOUNTS = '';
  assert.equal((await judge(png, 'c'.repeat(64), screen, step, undefined, store)).status, 'unavailable');
  process.env.QA_CLEF_FREE_ACCOUNTS = JSON.stringify(pool);
  assert.equal(checks, before);
  assert.equal(calls, 1);
  screen.version++;
  plan = 'paid';
  assert.equal((await evaluate()).status, 'unavailable');
  assert.equal(calls, 1);
  plan = 'free';
  defect = 0.9;
  assert.equal((await evaluate()).band, 'high');
  assert.equal((await advance('passed', [])).status, 'failed');
  malformed = true;
  screen.version++;
  assert.equal((await evaluate()).status, 'unavailable');
  assert.equal((await judge(undefined, hash, screen, step)).status, 'unavailable');
  assert.equal(calls, 3);
  for (const config of ['invalid', '[]', JSON.stringify([pool[0], pool[0]])]) {
    process.env.QA_CLEF_FREE_ACCOUNTS = config;
    assert.equal((await evaluate()).status, 'unavailable');
  }
  assert.equal(calls, 3);
  process.env.QA_CLEF_FREE_ACCOUNTS = JSON.stringify(pool);
  for (status of [429, 402, 401, 403]) {
    store.until = 0;
    const prior = calls;
    const started = Date.now();
    const results = await Promise.all([evaluate(), evaluate()]);
    assert(results.every(r => r.status === 'unavailable'));
    assert.equal(calls, prior + 1);
    if (status < 404 && status !== 402) assert.equal(store.until, Infinity);
    else assert(store.until >= started + 172800000 && Number.isFinite(store.until));
    delete require.cache[require.resolve('../dist/qa-runs/clef')];
    judge = require('../dist/qa-runs/clef').judge;
    assert.equal((await evaluate()).status, 'unavailable');
    assert.equal(calls, prior + 1);
  }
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
