const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { MessageChannel } = require('node:worker_threads');
const { QaRun } = require('../dist/qa-runs/qa-run.entity');
const { prepareHandoff } = require('../dist/qa-runs/review-handoff');
const { validateDraft } = require('../dist/workflows/revisions');
const { inboxDraft, inboxHref, inboxCheckpoint: pin, inboxDataset } = require('../dist/qa-worker/recipe');
const fixture = require('./review-preflight.self-check');

validateDraft(inboxDraft());
module.exports = (exercise, owner) => fixture(async ({ db, setup, launch, revision, env, records }) => {
  const origin = new URL(inboxHref).origin;
  const grant = env.grants[0];
  Object.assign(grant, { origin, accountId: pin.persona });
  grant.operations.push('navigate');
  Object.assign(env, { id: pin.environment, origins: [origin], credentialRefs: { member: 'QA_SECRET_INBOX' } });
  revision.draft = inboxDraft();
  const checkpoint = { ...pin, workflowId: revision.workflowId, revisionId: revision.id, build: env.deployedBuild };
  let override = {}, writes = 0;
  setup.gateway = { async open(scope) {
    const owned = () => [...records.values()].filter(r => r.runId === scope.runId);
    return {
      role: 'member', permissions: ['read'],
      async inspect() {
        return { origin, accountId: pin.persona, build: checkpoint.build, fixtureRevision: pin.fixtureRevision,
          expiresAt: Date.now() + 60000, visible: owned().map(r => r.id),
          inbox: { channel: scope.runId, inboundOnly: true, disposable: true, mock: true,
            authorizedRevision: revision.id, rows: owned().map(r => ({ id: r.id, ...r.data })), ...override } };
      },
      async request(action, key, data, handle) {
        if (action === 'prepare') {
          assert(!records.has(key));
          writes++;
          records.set(key, { ...scope, key, id: randomUUID(), shared: false, data });
        }
        if (action === 'remove') {
          assert.equal(records.get(key).id, handle);
          assert.equal(records.get(key).runId, scope.runId);
          records.delete(key);
        }
        return records.get(key) ?? null;
      },
    };
  } };
  async function begin(mode = 'observe', href = inboxHref, point) {
    const start = await launch(undefined, point);
    const run = await db.manager.findOneByOrFail(QaRun, { id: start.runId });
    const b = run.state.branches[0];
    Object.assign(b, { persona: pin.persona, stepId: revision.draft.entry, seq: 0 });
    b.lease.tabId = '7';
    Object.assign(b.isolated, { origin, role: 'member' });
    b.isolated.review.href = href;
    Object.assign(b.isolated.review.binding, { checkpoint, mode, hints: 'hidden', answers: ['confirmed', 'issue', 'change'], evidence: ['after'] });
    await db.manager.save(run);
    return start;
  }
  if (exercise) return exercise({ db, setup, begin, records, env, checkpoint });
  const prepare = start => setup.prepareReview(start);
  assert.equal((await prepare(await begin('observe', 'https://production.invalid/inbox'))).ready, false);
  for (override of [{ authorizedRevision: null }, { inboundOnly: false }, { disposable: false },
    { channel: 'other' }, { mock: false }]) assert.equal((await prepare(await begin())).ready, false);
  override = {};
  checkpoint.expectedState = 'old-copy';
  assert.equal((await prepare(await begin())).ready, false);
  checkpoint.expectedState = pin.expectedState;
  grant.operations.pop();
  assert.equal((await prepare(await begin())).ready, false);
  grant.operations.push('navigate');
  assert.equal(writes, 0);
  for (override of [{ rows: [] }, { rows: [{}] }]) {
    assert.equal((await prepare(await begin())).ready, false);
    assert.equal(records.size, 0);
  }
  override = {};
  for (const mode of ['observe', 'interact']) {
    const start = await begin(mode);
    const receipt = await prepare(start);
    assert.equal(receipt.ready, true, receipt.blocker);
    assert.deepEqual(await prepare(start), receipt);
    assert.deepEqual([...records.values()].map(r => r.data), inboxDataset(start.runId));
    assert.equal(new Set([...records.values()].map(r => r.data.isRead)).size, 2);
    const { port1, port2 } = new MessageChannel();
    const commands = [];
    port2.on('message', cmd => {
      commands.push([cmd.step.action, cmd.step.target, cmd.stop]);
      port2.postMessage({ id: cmd.id, visible: true, href: inboxHref, tabId: '7', persona: pin.persona,
        build: checkpoint.build, fixtureRevision: pin.fixtureRevision, owned: receipt.owned,
        screenId: 'inbox', stateRef: pin.expectedState, facts: ['inbox-list', 'mixed-read-states'] });
    });
    const result = await prepareHandoff(db, setup, setup.environments, start, port1);
    port2.close();
    assert.equal(result.ready, true, result.blocker);
    assert.deepEqual(commands, [['navigate', inboxHref, false], ['manual', 'Inbox', true]]);
    await prepare({ ...start, intent: 'cancel' });
    assert.equal(records.size, 0);
  }
}, owner);
if (require.main === module) module.exports().catch(error => { console.error(error); process.exitCode = 1; });
