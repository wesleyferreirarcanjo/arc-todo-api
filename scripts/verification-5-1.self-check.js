const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Exceptions, requestHuman } = require('../dist/qa-runs/exceptions');
const { VerificationPolicy } = require('../dist/qa-runs/verification-policy');
const { evaluateEligibility } = require('../dist/tasks/verification-eligibility');

async function check(result) {
  const projectId = randomUUID(), userId = randomUUID(), taskId = randomUUID();
  const project = { id: projectId, acronym: 'EX', active: true, approved: true, ownerId: userId,
    verificationPolicy: { mode: 'assisted', stopped: false, epoch: 1 } };
  const snapshot = { project, candidateIds: [taskId], snapshotAt: new Date().toISOString(),
    protection: { approved: true, projectId: randomUUID(), roots: { 1: randomUUID(), 79: randomUUID() } },
    tasks: [{ id: taskId, projectId, ownerId: userId, status: 'todo', activity: 'idle', relevant: true,
      parentTaskId: null, childIds: [], originProjectId: projectId, producerTaskId: null, isBug: false,
      archivedInCycleId: null }] };
  const origin = 'https://test.example', workflowId = randomUUID(), accountId = 'customer';
  const environment = { kind: 'test', deployedBuild: 'build', origins: [origin], id: randomUUID(),
    grants: [{ origin, workflowId, accountId, operations: ['navigate'] }] };
  const page = { tabId: 'test', state: 'a'.repeat(64) };
  const branch = { id: 'one', persona: accountId, page, seq: 1, status: 'manual', stepId: 'ask',
    attempts: [], approvals: [] };
  const sibling = { id: 'two', persona: accountId, status: 'ready' };
  const run = { projectId, userId, createdAt: new Date(), id: randomUUID(), state: {
    environment, branches: [branch, sibling], options: { browser: 'remote' }, budgets: { timeoutMs: 60000 },
    verification: { epoch: 1, taskId, version: 'v', eligibility: evaluateEligibility(snapshot).version },
    revision: { workflowId, revision: 1, draft: { setupRef: 'fresh', steps: [{ id: 'ask', action: 'manual' }],
      edges: [{ from: 'ask', to: 'end' }] } } } };
  requestHuman(run.state, branch, 'Click cart');
  const { exceptionId } = branch.human[0];
  const stateRef = page.state, role = 'Customer', screen = 'Shop', dataVersion = 'd1';
  const observed = { accountId, role, screen, dataVersion, tabId: page.tabId, stateRef };
  const review = { exceptionId, runId: run.id, branchId: branch.id, seq: 1, accountId,
    role, screen, dataVersion, observed, goal: 'How would you shop?', discoverability: true,
    evidenceRef: 'masked', exploreUrl: origin + '/review' };
  const inventory = { read: async () => ({ snapshot, version: 'v', repository: 'shop',
    guidedReview: true, granted: true, reviews: [review] }) };
  const tx = { find: async () => [run], findOneBy: async () => environment,
    findOne: async (_, { where }) => where.userId ? run : project };
  const db = { manager: tx, transaction: fn => fn(tx) };
  const access = { assertProjectAccess: async () => {} };
  const view = { ...page, frame: 'iVBORw0KGgo=' };
  const service = new Exceptions(db, access, { resolve: async () => environment },
    { append: async () => {} }, null, { watch() {}, get: () => view }, b => { b.status = 'ready'; },
    async () => {}, new VerificationPolicy(db, access, inventory));
  const list = () => service.reviews(projectId, userId);
  const args = [projectId, userId, exceptionId];
  const reply = { guided: true, expectedSeq: 1, result, role, screen, dataVersion, tabId: page.tabId,
    stateRef, evidenceRefs: ['masked'] };
  const answer = (changes = {}) => service.resolveHuman(...args, { ...reply, ...changes });
  assert.equal((await list()).length, 1);
  assert.equal((await service.open(...args, {})).status, 'stale');
  assert.equal((await service.open(...args, reply)).prompt, review.goal);
  for (const field of ['role', 'screen', 'stateRef', 'accountId', 'dataVersion']) {
    const before = observed[field];
    observed[field] = 'other';
    assert.deepEqual(await list(), []);
    assert.equal((await answer()).status, 'stale');
    observed[field] = before;
  }
  for (const change of [{ expectedSeq: 2 }, { evidenceRefs: ['wrong'] }, { guided: false }])
    assert.equal((await answer(change)).status, 'stale');
  project.verificationPolicy.stopped = true;
  assert.deepEqual(await list(), []);
  assert.equal((await answer()).status, 'stale');
  project.verificationPolicy.stopped = false;
  assert.equal((await answer()).status, result === 'confirmed' ? 'resumed' : 'stopped');
  assert.equal((await answer()).status, 'stale');
  assert.equal(branch.human[0].result, result);
  assert.equal(sibling.status, 'ready');
  assert.deepEqual(await list(), []);
}
Promise.all(['confirmed', 'issue', 'change'].map(check)).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
