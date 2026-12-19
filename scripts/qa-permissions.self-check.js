const assert = require('node:assert/strict');
const { QaPolicy } = require('../dist/qa-runs/policy');
const { QaCredentials } = require('../dist/qa-runs/credentials');
async function check() {
  const policy = new QaPolicy();
  const credentials = new QaCredentials();
  const scope = {
    projectId: 'p',
    runId: 'r',
    environmentRef: 'env',
    accountId: 'guest',
  };
  const origin = 'https://forma.test';
  const operations = [
    'navigate',
    'redirect',
    'setup',
    'password',
    'submit',
    'create',
    'update',
    'delete',
  ];
  const environment = {
    id: 'env',
    projectId: 'p',
    kind: 'production',
    origins: [origin],
    credentialRefs: { guest: 'QA_SECRET_FORMA' },
    grants: [
      { accountId: 'guest', workflowId: 'checkout', origin, operations },
    ],
  };
  const ctx = {
    ...scope,
    environment,
    ownerId: 'owner',
    workflowId: 'checkout',
    tabId: 't',
    ownedRecords: ['order'],
    active: true,
  };
  const intent = {
    ...scope,
    workflowId: 'checkout',
    tabId: 't',
    origin,
    operation: 'delete',
    target: 'order',
    consequence: 'Remove order',
  };
  const page = {
    origin,
    tabId: 't',
    target: 'order',
    state: 'cart',
    consent: true,
    manual: false,
  };
  let sends = 0;
  const dispatch = (approval) =>
    policy.dispatch(
      ctx,
      intent,
      page,
      () => {
        sends++;
      },
      approval,
    );
  const approve = () => policy.approve('owner', ctx, intent, page);
  for (const key of Object.keys(intent)) {
    assert.equal(
      policy.authorize(ctx, { ...intent, [key]: 'other' }, page),
      key === 'consequence' ? 'challenge' : 'deny',
      key,
    );
  }
  for (const change of [
    { consent: false },
    { consent: undefined },
    { manual: true },
    { target: 'customer' },
    { tabId: 'other' },
    { origin: origin + '.evil' },
  ]) {
    assert.equal(policy.authorize(ctx, intent, { ...page, ...change }), 'deny');
  }
  assert.equal(
    policy.authorize({ ...ctx, ownedRecords: [] }, intent, page),
    'deny',
  );
  assert.equal(
    policy.authorize(
      { ...ctx, environment: { ...environment, grants: [] } },
      intent,
      page,
    ),
    'deny',
  );
  assert.equal(
    policy.authorize(
      { ...ctx, environment: { ...environment, kind: 'unknown' } },
      intent,
      page,
    ),
    'challenge',
  );
  assert.throws(() => policy.approve('visitor', ctx, intent, page));
  assert.equal(await dispatch(), 'challenge');
  const expired = approve();
  const now = Date.now;
  try {
    Date.now = () => now() + 121000;
    assert.equal(await dispatch(expired), 'deny');
  } finally {
    Date.now = now;
  }
  const changed = approve();
  assert.equal(
    policy.authorize(ctx, intent, { ...page, state: 'paid' }, changed),
    'deny',
  );
  assert.equal(await dispatch(changed), 'deny');
  const stopped = approve();
  policy.invalidate(scope.runId);
  assert.equal(await dispatch(stopped), 'deny');
  assert.equal(sends, 0);
  const valid = approve();
  assert.deepEqual(await Promise.all([dispatch(valid), dispatch(valid)]), [
    'allow',
    'deny',
  ]);
  const uncertain = approve();
  await assert.rejects(
    policy.dispatch(
      ctx,
      intent,
      page,
      async () => {
        throw new Error('send timed out');
      },
      uncertain,
    ),
    /timed out/,
  );
  assert.equal(await dispatch(uncertain), 'deny');
  assert.equal(sends, 1);
  environment.kind = 'test';
  const secret = 'synthetic-sensitive-value';
  process.env.QA_SECRET_FORMA = secret;
  const handle = credentials.issue(environment, scope);
  assert.throws(() =>
    credentials.resolveCredential(handle, { ...scope, runId: 'other' }),
  );
  const evidence = [];
  for (const operation of operations) {
    const step = { ...intent, operation };
    assert.equal(
      await policy.dispatch(ctx, step, page, () => {
        if (operation === 'password')
          assert.equal(credentials.resolveCredential(handle, scope), secret);
        evidence.push(
          policy.evidence({ ...step, input: secret, capture: secret }),
        );
      }),
      'allow',
    );
  }
  assert.ok(!JSON.stringify(evidence).includes(secret));
  credentials.revoke(scope.runId);
  assert.throws(() => credentials.resolveCredential(handle, scope));
  delete process.env.QA_SECRET_FORMA;
}
void check();
