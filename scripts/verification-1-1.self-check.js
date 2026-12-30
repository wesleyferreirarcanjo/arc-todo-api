const assert = require('node:assert/strict');
const { evaluateEligibility } = require('../dist/tasks/verification-eligibility');

const task = {
  id: 'old', projectId: 'board', originProjectId: 'board', parentTaskId: null, producerTaskId: null,
  childIds: [], relevant: true, ownerId: 'owner', status: 'dev_test',
  isBug: false, archivedInCycleId: null, activity: 'idle',
  createdAt: '2018-01-01T00:00:00Z',
};
const snapshot = {
  project: { id: 'board', acronym: 'syn', active: true, ownerId: 'owner', approved: true },
  protection: { approved: true, projectId: 'restricted', roots: { 1: 'alpha', 79: 'beta' } },
  snapshotAt: '2030-01-01T00:00:00Z', candidateIds: ['old'], tasks: [task],
};
const preview = (changes = {}) => evaluateEligibility({ ...snapshot, ...changes });
const initial = preview();
assert.deepEqual(initial.eligibleIds, ['old']);
assert.deepEqual(initial.inclusions, [{ id: 'old', reason: 'approved-relevant-idle-family' }]);
assert.deepEqual(initial.exclusions, []);
assert.deepEqual(preview({ candidateIds: [] }).eligibleIds, []);
assert.equal(preview({ snapshotAt: '2030-01-02T00:00:00Z' }).version, initial.version);
function denied(changes, reason) {
  const result = preview(changes);
  assert.deepEqual(result.eligibleIds, []);
  assert.deepEqual(result.exclusions, [{ id: 'old', reason }]);
  assert.notEqual(result.version, initial.version);
}
for (const change of [{ active: false }, { approved: false }, { ownerId: null }]) {
  denied({ project: { ...snapshot.project, ...change } }, 'unapproved-project');
}
denied({ protection: null }, 'unresolved-scope');
denied({ protection: { ...snapshot.protection, roots: { 1: 'alpha' } } }, 'unresolved-scope');
for (const [change, reason] of [
  [{ relevant: false, updatedAt: snapshot.snapshotAt }, 'not-relevant'],
  [{ originProjectId: 'restricted' }, 'protected'], [{ originProjectId: undefined }, 'unresolved-scope'],
  [{ ownerId: null }, 'unknown-owner'], [{ projectId: 'other' }, 'mixed-family'],
  [{ isBug: true }, 'bug'], [{ archivedInCycleId: 'cycle' }, 'archived'],
  [{ childIds: ['missing'] }, 'incomplete-family'], [{ parentTaskId: 'another' }, 'subtask'],
  [{ producerTaskId: 'generator' }, 'generated'],
  ...['done', 'in_progress', 'qa_test'].map(status => [{ status }, 'status']),
  ...['session', 'generator', 'agent', 'job', 'queue', undefined].map(activity => [{ activity }, 'activity']),
]) denied({ tasks: [{ ...task, ...change }] }, reason);

const parent = { ...task, childIds: ['child'] };
const child = { ...task, id: 'child', parentTaskId: 'old', status: 'todo' };
const family = preview({ tasks: [parent, child] });
assert.deepEqual(family.eligibleIds, ['old']);
assert.notEqual(family.version, initial.version);
denied({ tasks: [task, child] }, 'incomplete-family');
denied({ tasks: [parent, { ...child, activity: 'generator' }] }, 'activity');
denied({ tasks: [parent, { ...child, relevant: false }] }, 'not-relevant');
denied({ tasks: [parent, { ...child, producerTaskId: undefined }] }, 'unresolved-scope');
denied({ tasks: [parent, { ...child, projectId: 'other' }] }, 'mixed-family');
denied({ tasks: [parent, { ...child, ownerId: null }] }, 'unknown-owner');
denied({ tasks: [parent, { ...child, isBug: true }] }, 'bug');
assert.equal(preview({ tasks: [task, { ...task, id: 'foreign', projectId: 'other', activity: 'job' }] }).version, initial.version);

const protectedFacts = { get status() { throw Error('protected contents accessed'); } };
for (const root of ['alpha', 'beta']) {
  const producer = { id: 'source', projectId: 'other', parentTaskId: root };
  denied({ tasks: [parent, { ...child, producerTaskId: 'source' }, producer] }, 'protected');
  denied({ tasks: [{ ...task, parentTaskId: root }] }, 'protected');
  assert.deepEqual(preview({ candidateIds: [root], tasks: [] }).exclusions, [{ id: root, reason: 'protected' }]);
}
for (const change of [{ id: 'restricted' }, { acronym: 'ARJ' }]) {
  denied({ project: { ...snapshot.project, ...change }, tasks: [protectedFacts] }, 'protected');
}
