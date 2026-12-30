import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { ManualReview, validateAnswer } from './manual-review';

const answer = { exercise: ['lia', 'Unread badge', 'found', ''], result: 'pass',
  results: { priority: 'pass', discovery: 'pass' } };
assert.deepEqual(validateAnswer(answer), answer);
for (const exercise of [[], ['lia', '', 'found', ''], ['lia', 'badge', 'lost', 'where?'],
  ['outside', 'badge', 'found', '']]) assert.throws(() => validateAnswer({ ...answer, exercise }));
assert.throws(() => validateAnswer({ ...answer, result: 'fail' }));
assert.throws(() => validateAnswer({ ...answer, results: undefined }));
const lost = { exercise: ['bruno', 'color', 'lost', 'menu'], result: 'fail',
  results: { priority: 'pass', discovery: 'fail' } };
assert.deepEqual(validateAnswer(lost), lost);

const error = { step: 'priority', kind: 'runtime', count: 1 };
for (const errors of [[{ ...error, message: 'private' }], [error, error], [{ ...error, step: 'other' }],
  [{ ...error, count: 1000 }], [{ ...error, kind: 'url' }], [null]]) {
  assert.throws(() => validateAnswer({ ...answer, errors }));
}
assert.throws(() => validateAnswer({ ...lost, evidenceId: randomUUID() }));

async function check() {
  const user = { user: { id: randomUUID() } };
  const task = randomUUID();
  const api = new ManualReview({} as never, {} as never, {} as never);
  Object.assign(process.env, { ARC_REVIEW_TASK_ID: task, ARC_REVIEW_PROJECT_ID: randomUUID(),
    ARC_REVIEW_USER_ID: user.user.id, ARC_REVIEW_ORIGIN: 'https://example.org',
    ARC_REVIEW_BUILD: 'fictional-inbox-v1' });
  assert.deepEqual(await api.inbox({ user: { id: randomUUID() } }), { items: [] });
  await assert.rejects(api.read(user, randomUUID()), /Forbidden/);
  process.env.ARC_REVIEW_BUILD = 'wrong';
  await assert.rejects(api.read(user, task), /Forbidden/);
}
void check();
