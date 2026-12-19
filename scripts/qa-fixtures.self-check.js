const assert = require('node:assert/strict');
const { QaSetup } = require('../dist/qa-runs/setup');
const { QaPolicy } = require('../dist/qa-runs/policy');

async function check() {
  const origin = 'https://forma.test';
  const environment = {
    id: 'preview',
    projectId: 'forma',
    kind: 'test',
    origins: [origin],
    grants: [
      {
        accountId: 'guest',
        workflowId: 'checkout',
        origin,
        operations: ['setup', 'create', 'delete'],
      },
    ],
  };
  const runs = ['one', 'two', 'three'].map((id) => ({
    id,
    projectId: 'forma',
    userId: 'owner',
    active: true,
    state: {
      environment,
      revision: { workflowId: 'checkout', draft: { environmentRef: 'preview', setupRef: 'order' } },
      branches: [
        {
          id: 'branch',
          persona: 'guest',
          status: 'leased',
          lease: { until: Date.now() + 60000 },
          attempts: [{ action: 'reset' }],
        },
      ],
    },
  }));
  const ledger = new Map();
  const manager = {
    findOne: async (_, { where }) => runs.find((r) => r.id === where.id),
    find: async (_, { where }) =>
      [...ledger.values()].filter((row) => Object.entries(where).every(([k, v]) => row[k] === v)),
    save: async (row) => row.key && ledger.set(row.key, row),
  };
  const setup = new QaSetup(
    { transaction: (fn) => fn(manager) },
    { resolve: async () => environment },
    new QaPolicy(),
  );
  const recipe = {
    account: 'guest',
    origin,
    resources: [{ name: 'order', routine: 'orders', method: 'api', count: 1, cleanup: 'remove' }],
  };
  setup.recipe = async () => recipe;
  const orders = new Map();
  setup.request = async (scope, resource, action, key) => {
    if (action === 'prepare') {
      orders.set(key, { key, runId: scope.runId, environmentRef: 'preview', id: 'order-' + key });
      if (scope.runId === 'one') throw Error('interrupted');
    }
    if (action === 'remove') orders.delete(key);
    return orders.get(key) ?? null;
  };
  const prepare = (id, env = 'preview') => setup.prepare(id, 'order', env);
  await assert.rejects(prepare('one', 'other'));
  const [, handles] = await Promise.all([assert.rejects(prepare('one')), prepare('two')]);
  assert.equal(orders.size, 2);
  runs[0].active = false;
  assert.equal((await setup.cleanup('one')).removed.length, 1);
  assert.deepEqual((await setup.cleanup('one')).unresolved, []);
  assert.deepEqual(
    [...orders.values()].map((r) => r.id),
    handles,
  );
  recipe.shared = true;
  await assert.rejects(prepare('three'));
  assert.equal(orders.size, 1);
  recipe.shared = false;
  recipe.resources.push({ ...recipe.resources[0], name: 'missing', routine: '' });
  await assert.rejects(prepare('three'));
  assert.equal(orders.size, 1);
  recipe.resources.pop();
  recipe.resources.push({ ...recipe.resources[0], name: 'customer', method: 'database' });
  await assert.rejects(prepare('three'));
  assert.equal(orders.size, 1);
  recipe.resources.pop();
  const order = [...orders.values()][0];
  order.environmentRef = 'other';
  runs[1].active = false;
  assert.equal((await setup.cleanup('two')).unresolved.length, 1);
  assert.equal(orders.size, 1);
}
check().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
