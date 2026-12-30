import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { ManualReview, validateAnswer } from './manual-review';
import { normalizeTaskMetadata } from '../tasks/task-metadata.util';

const answer = { exercise: ['priority-visible', 'discovery-visible'], result: 'pass',
  results: { priority: 'pass', discovery: 'pass' } };
assert.deepEqual(validateAnswer(answer), answer);
for (const exercise of [[], ['lia', '', 'found', ''], ['lia', 'badge', 'lost', 'where?'],
  ['outside', 'badge', 'found', '']]) assert.throws(() => validateAnswer({ ...answer, exercise }));
assert.throws(() => validateAnswer({ ...answer, result: 'fail' }));
assert.throws(() => validateAnswer({ ...answer, results: undefined }));
const lost = { exercise: ['priority-visible', 'discovery-unresolved'], result: 'fail',
  results: { priority: 'pass', discovery: 'fail' } };
assert.deepEqual(validateAnswer(lost), lost);
assert.throws(() => validateAnswer({ ...answer, exercise: lost.exercise }));
const step = { id: 'step-1', preparation: 'Set up', stoppingPoint: 'Visible', humanDecision: 'Ready?',
  acceptanceCriteria: 'Visible', continuation: 'Finish' };
const workflow = { workflowId: 'manual', revision: 'manual-v1', steps: [step] };
const metadata = { reviewWorkflow: workflow };
assert.deepEqual(normalizeTaskMetadata('other', metadata), metadata);
assert.deepEqual(normalizeTaskMetadata('coding', { ...metadata, branch: 'main' }), { ...metadata, branch: 'main' });
assert.throws(() => normalizeTaskMetadata('coding', { ...metadata, implementationNotes: 'a'.repeat(10000),
  reviewWorkflow: { ...workflow, steps: Array.from({ length: 10 }, (_, i) =>
    ({ ...step, id: 'step-' + (i + 1), humanDecision: 'x'.repeat(500), preparation: 'y'.repeat(500) })) } }));
assert.deepEqual(normalizeTaskMetadata('coding', { branch: 'x' }, undefined, metadata), { ...metadata, branch: 'x' });
assert.deepEqual(normalizeTaskMetadata('coding', { reviewWorkflow: null }, undefined, metadata), {});
for (const invalid of [{ ...workflow, url: 'https://example.org' }, { ...workflow, steps: [] },
  { ...workflow, steps: [{ ...step, preparation: 'https://example.org' }] }, { ...workflow, revision: 'untrusted' }])
  assert.throws(() => normalizeTaskMetadata('other', { reviewWorkflow: invalid }));

const error = { step: 'priority', kind: 'runtime', count: 1 };
for (const errors of [[{ ...error, message: 'private' }], [error, error], [{ ...error, step: 'other' }],
  [{ ...error, count: 1000 }], [{ ...error, kind: 'url' }], [null]]) {
  assert.throws(() => validateAnswer({ ...answer, errors }));
}
assert.throws(() => validateAnswer({ ...lost, evidenceId: randomUUID() }));

async function check() {
  const user = { user: { id: randomUUID() } };
  const task = randomUUID();
  const api = new ManualReview({} as never, {} as never, {} as never, {} as never);
  Object.assign(process.env, { ARC_REVIEW_TASK_ID: task, ARC_REVIEW_PROJECT_ID: randomUUID(),
    ARC_REVIEW_USER_ID: user.user.id, ARC_REVIEW_ORIGIN: 'https://example.org',
    ARC_REVIEW_BUILD: 'postinfinito-inbox-v1' });
  assert.deepEqual(await api.inbox({ user: { id: randomUUID() } }), { items: [] });
  await assert.rejects(api.read(user, randomUUID()), /Forbidden/);
  process.env.ARC_REVIEW_BUILD = 'wrong';
  await assert.rejects(api.read(user, task), /Forbidden/);
}
void check();
