const assert = require('node:assert/strict');
const { learn, readiness, validatedAction } = require('../dist/qa-runs/learn');
const { exportSpec } = require('../dist/qa-runs/export-spec');

const actions = [
  { action: 'navigate', target: '/', path: '/', expect: { selector: 'p', text: 'Ready' } },
  {
    action: 'fill',
    target: '#zip',
    selector: '#zip',
    inputRef: 'QA_INPUT_ZIP',
    expect: { selector: 'p', text: 'Total $53' },
  },
  { action: 'pass', target: 'p', expect: { selector: 'p', text: 'Total $53' } },
];
const steps = actions.map(({ action, target, expect }, i) => ({
  id: ['open', 'valid', 'done'][i],
  action,
  target,
  preconditions: [],
  sideEffects: [],
  checkpoint: 'none',
  requiresAi: false,
  outcome: { expected: [expect.text], forbidden: ['Invalid ZIP'], deadlineMs: 1000 },
}));
const branch = {
  id: 'b',
  persona: 'guest',
  status: 'passed',
  attempts: steps.map((step, i) => ({
    stepId: step.id,
    action: step.action,
    result: 'passed',
    recipe: actions[i],
    nextStepId: steps[i + 1]?.id,
  })),
};
const state = {
  options: { mode: 'assisted', browser: 'remote' },
  revision: {
    id: 'revision',
    draft: { entry: 'open', setupRef: 'guest', steps: [...steps, { ...steps[1], id: 'short' }] },
  },
  branches: [branch],
};
assert.equal(readiness(state).branches[0].coverage, 'untested');
assert.equal(validatedAction(steps[1], { ...actions[1], value: 'synthetic-secret' }), undefined);
assert.equal(validatedAction(steps[1], { ...actions[1], code: 'eval()' }), undefined);
assert.equal(
  validatedAction(steps[1], { ...actions[1], expect: { selector: 'p', text: 'Total' } }),
  undefined,
);
for (const gate of [{ requiresAi: true }, { checkpoint: 'manual' }]) {
  Object.assign(steps[1], gate);
  assert.equal(learn(state, branch).blockers[0].stepId, 'valid');
  Object.assign(steps[1], { requiresAi: false, checkpoint: 'none' });
}
assert.equal(learn(state, branch, [...actions, { action: 'click' }]).blockers.length, 1);
const { candidate } = learn(state, branch, actions);
branch.candidate = candidate;
assert.deepEqual(readiness(state).uncovered, ['short']);
assert.equal(readiness(state).branches[0].coverage, 'learned');
const spec = exportSpec(candidate);
assert.match(spec, /Total \$53/);
assert.doesNotMatch(spec, /synthetic-secret|model|clef/i);

async function replay() {
  const { Runner } = require('../dist/qa-runs/runner');
  const { run } = require('../dist/qa-worker/main');
  const fs = require('node:fs/promises');
  const { join } = require('node:path');
  const dir = await fs.mkdtemp(join(__dirname, 'qa-learn-'));
  const rows = [];
  const tx = {
    query: async () => [],
    find: async (_, { where }) =>
      rows.filter((row) => Object.entries(where).every(([k, v]) => row[k] === v)),
    findOne: async (...args) => (await tx.find(...args))[0],
    findOneBy: async (entity, where) => tx.findOne(entity, { where }),
    insert: async (_, batch) => rows.push(...batch),
    save: async (row) => row,
  };
  let calls = 0,
    warning = false;
  const server = require('node:http').createServer(async (req, res) => {
    if (req.url === '/') {
      res.setHeader('Content-Type', 'text/html');
      return res.end(
        `<p>Ready</p><input id="zip" oninput="document.querySelector('p').textContent=this.value==='12345'?'Total $53':'Invalid ZIP'">${warning ? '<strong>Invalid ZIP</strong>' : ''}`,
      );
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    const [, , id, action] = req.url.split('/');
    if (id === 'claim')
      return res.end(JSON.stringify(await runner.claim(body.worker, body.capabilities)));
    if (action === 'live') return res.end('false');
    if (action === 'authorize') return res.end(JSON.stringify(await runner.authorize(id, body)));
    if (action === 'advance') {
      const event = await runner.advance(id, body.branchId, body.expectedSeq, body);
      res.end(JSON.stringify(event));
      if (['passed', 'failed'].includes(event.status)) setTimeout(() => stop.abort(), 30);
      return;
    }
    calls++;
    res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const env = {
    projectId: 'p',
    id: 'preview',
    kind: 'test',
    origins: [origin],
    deployedBuild: 'build',
  };
  const revision = {
    ...state.revision,
    id: crypto.randomUUID(),
    projectId: 'p',
    workflowId: 'w',
    draft: {
      ...state.revision.draft,
      environmentRef: 'preview',
      budgets: { maxSteps: 10, timeoutMs: 30000 },
      edges: [
        { from: 'open', to: 'valid' },
        { from: 'open', to: 'short' },
        { from: 'valid', to: 'done' },
      ],
    },
  };
  const runner = new Runner(
    { transaction: (fn) => fn(tx) },
    { assertProjectAccess: async () => {} },
    { resolve: async () => [revision] },
    { resolve: async () => env },
    { authorize: () => 'allow', invalidate() {} },
    { revoke() {} },
  );
  const [id] = await runner.start(
    {
      projectId: 'p',
      userId: 'u',
      revisionRefs: [revision.id],
      environmentRef: 'preview',
      personas: ['guest'],
      strategy: 'strict',
      mode: 'assisted',
    },
    'guided',
  );
  const branchId = rows[0].state.branches[0].id;
  const recipes = [
    {
      projectId: 'p',
      environmentId: 'preview',
      origin,
      revisionId: revision.id,
      persona: 'guest',
      setupRef: 'guest',
      steps: { open: { ...actions[0], nextStepId: 'valid' }, valid: actions[1], short: actions[1], done: actions[2] },
    },
  ];
  let stop;
  const drive = async () => {
    stop = new AbortController();
    await run(
      origin,
      'worker-token',
      recipes,
      dir,
      AbortSignal.any([stop.signal, AbortSignal.timeout(15000)]),
    );
  };
  process.env.QA_INPUT_ZIP = '12345';
  try {
    await drive();
    const { summary } = await runner.offline('p', 'u', id, branchId, true);
    assert.equal(summary.branches[0].coverage, 'learned');
    await runner.replay('p', 'u', id, branchId, 'offline');
    await drive();
    assert.equal((await runner.offline('p', 'u', id)).summary.branches[0].coverage, 'verified');
    const spec = await runner.export('p', 'u', id, branchId);
    assert.ok(!spec.includes('12345'));
    await fs.writeFile(join(dir, 'workflow.spec.ts'), spec);
    await fs.writeFile(
      join(dir, 'playwright.config.js'),
      'module.exports=' +
        JSON.stringify({ use: { baseURL: origin }, outputDir: join(dir, 'output') }),
    );
    await require('node:util').promisify(require('node:child_process').execFile)(
      process.execPath,
      [join(require.resolve('playwright/package.json'), '..', 'cli.js'), 'test', '--reporter=line'],
      { cwd: dir },
    );
    warning = true;
    await runner.replay('p', 'u', id, branchId, 'wrong-warning');
    await drive();
    assert.equal(rows[2].state.branches[0].status, 'failed');
    assert.equal(rows[2].state.branches[0].stepId, 'open');
    assert.equal((await runner.offline('p', 'u', id)).summary.branches[0].coverage, 'learned');
    assert.equal(calls, 0);
  } finally {
    server.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
}
replay().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
