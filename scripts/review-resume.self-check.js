const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { reviewContinuation } = require('../dist/qa-runs/control');

async function check() {
  assert.equal(typeof reviewContinuation, 'function');
  const userId = randomUUID();
  const first = { projectId: randomUUID(), taskId: randomUUID(), revision: randomUUID(),
    readiness: 'ready', deferred: false, skipped: false, decisions: [
      { decisionId: 'observe', fingerprint: 'current', exceptionId: randomUUID() },
      { decisionId: 'find', fingerprint: 'second', exceptionId: randomUUID() },
    ] };
  const other = { ...first, projectId: randomUUID(), taskId: randomUUID() };
  const h = { projectId: first.projectId, userId, runId: randomUUID(), branchId: 'branch', leaseId: 'lease',
    decisionId: 'observe', fingerprint: 'current', seq: 3, build: 'build', fixtureRevision: 'one',
    stateRef: 'inbox', expiresAt: Date.now() + 60000 };
  const receipt = { id: randomUUID(), userId, disposition: 'pause', attempt: { ...h } };
  let current = first;
  const cleaned = [];
  const setup = { prepareReview: async input => { cleaned.push(input); return { ready: false, blocker: 'cancelled' }; } };
  const read = async () => [other, current];
  const session = reviewContinuation(userId, [first], read, setup);
  assert.equal((await session.next(first, 'observe')).taskId, first.taskId);
  await assert.rejects(session.next(other, 'observe'));
  current = { ...first, decisions: [...first.decisions, { decisionId: 'new', fingerprint: 'extra', exceptionId: randomUUID() }] };
  assert.deepEqual((await session.next(first, 'observe')).decisions, first.decisions);
  await assert.rejects(session.next(first, 'new'));
  for (const change of [{ revision: 'old' }, { skipped: true }, { deferred: true },
    { decisions: [{ ...first.decisions[0], fingerprint: 'obsolete' }] }]) {
    current = { ...first, ...change };
    await assert.rejects(session.next(first, 'observe'));
  }
  current = first;
  const send = session.respond(first, h, async () => receipt);
  for (const key of ['build', 'fixtureRevision', 'stateRef', 'seq', 'fingerprint', 'runId']) {
    receipt.attempt[key] = 'stale';
    await assert.rejects(send(h, { result: 'pause', assisted: false }));
    receipt.attempt[key] = h[key];
  }
  assert.equal(cleaned.length, 0);
  const paused = await send(h, { result: 'pause', assisted: false });
  assert.equal(paused.cleanup.runId, h.runId);
  assert.equal(paused.cleanup.released, true);
  assert.deepEqual(await send(h, { result: 'pause', assisted: false }), paused);
  assert.equal(cleaned.length, 1);
  assert.equal(cleaned[0].intent, 'cancel');
  assert.equal(cleaned[0].leaseId, h.leaseId);
  assert.equal((await session.next(first, 'find')).decisions[0].decisionId, 'find');
  await assert.rejects(session.next(other, 'find'));
}
check().catch(error => { console.error(error); process.exitCode = 1; });
