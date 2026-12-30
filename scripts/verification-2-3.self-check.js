const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { DataSource } = require('typeorm');
const { withCluster } = require('./pg-cluster');
const { resourceReport } = require('../dist/qa-runs/reporting');
const { withResources } = require('../dist/qa-worker/recipe');

async function check(db) {
  const definitions = ['payment', 'storage', 'queue', 'database', 'job'].map(kind => ({
    kind, name: kind, endpoint: 'https://' + kind + '.test/api', revision: 'v1',
    contract: { revision: 'v1', status: 200, result: 'accepted' },
  }));
  const run = { runId: randomUUID(), branchId: randomUUID(), kind: 'test', isolated: true,
    definitions, approvedEndpoints: definitions.map(d => d.endpoint), now: 100 };
  const scenario = [
    { name: 'payment', mode: 'simulate', steps: [{ outcome: 'lost', latency: 3 }, { outcome: 'ok' }] },
    { name: 'storage', mode: 'simulate', steps: ['full', 'unavailable', 'ok'].map(outcome => ({ outcome })) },
    { name: 'queue', mode: 'simulate', steps: [{ outcome: 'stopped' }, { outcome: 'ok' }] },
    { name: 'database', mode: 'simulate', steps: [{ outcome: 'unavailable' }, { outcome: 'ok' }] },
    { name: 'job', mode: 'simulate', steps: ['timeout', '429', '503', 'malformed', 'ok'].map(outcome => ({ outcome })) },
  ];
  await db.query('CREATE TABLE orders (id text PRIMARY KEY)');
  let saved;
  await withResources(run, scenario, async ({ bindings, advance, schedule, ledger, contracts }) => {
    saved = bindings;
    const send = name => bindings.request(bindings.endpoints[name], 'sale');
    // Disposable backend uses only the scoped transport. A callback and a retry
    // may race while reconciling the same payment with the order store.
    async function reconcile({ key, result }) {
      if (result === 'accepted')
        await db.query('INSERT INTO orders VALUES ($1) ON CONFLICT DO NOTHING', [key]);
    }
    async function checkout() {
      try {
        const reply = await send('payment');
        await reconcile(await reply.json());
        return 'Paid';
      } catch (error) {
        if (error.name !== 'TimeoutError') throw error;
        return 'Checking payment';
      }
    }
    assert.equal(await checkout(), 'Checking payment');
    assert.equal((await db.query('SELECT * FROM orders')).length, 0);
    schedule('payment', 'sale', 'pending', 10);
    schedule('payment', 'sale', 'accepted', 5);
    schedule('payment', 'sale', 'accepted', 5);
    assert.deepEqual(advance(4), []);
    const events = advance(1);
    assert.equal(events.length, 2);
    await Promise.all(events.map(reconcile));
    assert.equal(await checkout(), 'Paid');
    const late = advance(5);
    assert.equal(late[0].result, 'pending');
    await reconcile(late[0]);
    assert.deepEqual(await db.query('SELECT * FROM orders'), [{ id: 'sale' }]);
    assert.equal(ledger().filter(c => c.name === 'payment' && c.applied).length, 1);
    assert.equal(ledger()[0].at, 103);
    for (const [name, expected] of Object.entries({
      storage: [507, 503, 200], database: [503, 200], queue: [202, 200],
    })) {
      for (const status of expected) assert.equal((await send(name)).status, status);
      assert.equal(ledger().filter(c => c.name === name && c.applied).length, 1);
    }
    await assert.rejects(send('job'), { name: 'TimeoutError' });
    for (const status of [429, 503]) assert.equal((await send('job')).status, status);
    await assert.rejects((await send('job')).json());
    assert.equal((await send('job')).status, 200);
    assert.equal(resourceReport(contracts(), true).certifiable, true);
    assert.equal(resourceReport(contracts(), false).reason, 'application-failure');
  });
  await assert.rejects(saved.request(saved.endpoints.payment, 'sale'));
  const sample = { ...definitions[0].contract, revision: 'v0', secret: 'private', id: 'real' };
  const replay = [{ name: 'payment', mode: 'replay', fixture: sample }];
  await withResources(run, replay, async ({ bindings, contracts, ledger }) => {
    for (const url of ['https://unknown.test', definitions[0].endpoint, bindings.endpoints.payment + '/other'])
      await assert.rejects(bindings.request(url, 'sale'));
    assert.deepEqual(ledger(), []);
    const res = await bindings.request(bindings.endpoints.payment, 'sale');
    assert.deepEqual(await res.json(), { key: 'sale', result: 'accepted' });
    assert.ok(!JSON.stringify([ledger(), contracts()]).includes('private'));
    assert.deepEqual(resourceReport(contracts(), true),
      { reason: 'contract-mismatch', drift: ['payment'], certifiable: false });
  });
  const stale = { ...run, definitions: [{ ...definitions[0], revision: 'v0' }] };
  await withResources(stale, [scenario[0]], async ({ contracts, bindings }) => {
    await assert.rejects(bindings.request(bindings.endpoints.payment, 'sale'), { name: 'TimeoutError' });
    assert.equal(resourceReport(contracts(), true).reason, 'contract-mismatch');
  });
  let reads = 0;
  const sandbox = [{ name: 'payment', mode: 'sandbox' }];
  const grant = { runId: run.runId, branchId: run.branchId, name: 'payment',
    endpoint: definitions[0].endpoint, trigger: 'on-demand',
    async sample() { reads++; return { ...sample, revision: 'v1', status: 201 }; } };
  const unreachable = async () => assert.fail('Backend must not start');
  for (const overrides of [{ kind: 'production' }, { isolated: false }, { approvedEndpoints: [] },
    { sandbox: undefined }, { sandbox: { ...grant, branchId: randomUUID() } },
    { sandbox: { ...grant, endpoint: 'https://unknown.test' } }])
    await assert.rejects(withResources({ ...run, sandbox: grant, ...overrides }, sandbox, unreachable), /denied/);
  assert.equal(reads, 0);
  await withResources({ ...run, sandbox: grant }, sandbox, async ({ bindings, contracts }) => {
    assert.equal((await bindings.request(bindings.endpoints.payment, 'sale')).status, 201);
    assert.equal(resourceReport(contracts(), true).reason, 'contract-mismatch');
  });
  assert.equal(reads, 1);
  assert.equal(resourceReport([], true).certifiable, false);
  await assert.rejects(withResources(run, scenario, async ({ bindings, contracts }) => {
    saved = bindings;
    assert.equal(resourceReport(contracts(), true).reason, 'missing-evidence');
    throw Error('interrupted');
  }), /interrupted/);
  await assert.rejects(saved.request(saved.endpoints.payment, 'sale'));
}
withCluster(async options => {
  const db = await new DataSource(options).initialize();
  const { channel } = require('node:diagnostics_channel');
  const requests = [channel('undici:request:create'), channel('http.client.request.start')];
  let outbound = 0;
  const count = () => outbound++;
  for (const request of requests) request.subscribe(count);
  try {
    await check(db);
    assert.equal(outbound, 0);
  } finally {
    for (const request of requests) request.unsubscribe(count);
    await db.destroy();
  }
}).catch(error => { console.error(error); process.exitCode = 1; });
