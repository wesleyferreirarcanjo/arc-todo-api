// npm run build && node scripts/qa-journey.pilot.js ../arc-todo-mcp/.venv ../arc-todo-mcp
// Requires Docker, Playwright Chromium and local llama-server on port 44115.
// Optional --clef sends one masked synthetic checkout checkpoint to Clef Flash.
// Or --extended <web checkout> <extension checkout> to test the local browser adapters.
// The extended run uses OpenSSL (PATH or OPENSSL_BIN) for a temporary loopback certificate.
const clefAccounts = process.env.QA_CLEF_FREE_ACCOUNTS;
for (const key of Object.keys(process.env)) if (key.startsWith('QA_CLEF_')) delete process.env[key];
const assert = require('node:assert/strict');
const { randomUUID: id } = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');
const { mkdtempSync, rmSync } = require('node:fs');
const { resolve, join } = require('node:path');
const { tmpdir } = require('node:os');
const { once } = require('node:events');
const { setTimeout: sleep } = require('node:timers/promises');
const { createServer } = require('node:http');
const { NestFactory } = require('@nestjs/core');
const { DataSource } = require('typeorm');
const { run } = require('../dist/qa-worker/main');

const host = '127.0.0.1';
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
const dir = mkdtempSync(join(tmpdir(), 'forma-'));
const signal = new AbortController();
let app,
  mcp,
  worker,
  container,
  storage,
  orders = 0,
  clipped = false,
  renamed = false;
const fixture = createServer((req, res) => {
  if (req.url === '/orders' && req.method === 'POST') {
    orders++;
    return res.end('Accepted');
  }
  res.setHeader('Content-Type', 'text/html');
  res.end(`<title>Forma</title><h1>Guest checkout</h1><p>1 print with shipping $53</p>
  ${clipped ? '<style>output{display:block;width:12px;overflow:hidden}</style>' : ''}
  <label>ZIP <input id="zip"></label><button id="${renamed ? 'decline-v2' : 'decline'}" onclick="document.querySelector('output').innerText='Declined'">Decline</button><button id="pay">Place order</button>
  <output>Ready</output><script>
  const out = document.querySelector('output');
  zip.oninput = () => out.innerText = zip.value.length===5?'Valid ZIP':'Short ZIP';
  pay.onclick = async () => {
    if(zip.value.length!==5) return;
    out.innerText = await (await fetch('/orders',{method:'POST'})).text();
  }</script>`);
});
async function pilot() {
  assert(
    process.argv[2] && process.argv[3],
    'Provide MCP virtual environment and source directories',
  );
  const withClef = process.argv[4] === '--clef';
  if (withClef) assert(clefAccounts, 'Missing Clef configuration');
  process.chdir(dir); // Never load a checkout's .env into the disposable API.
  const password = id();
  storage = docker(
    'run',
    '--rm',
    '-d',
    '-p',
    '127.0.0.1::8333',
    'chrislusf/seaweedfs:3.99',
    'server',
    '-s3',
    '-master.volumeSizeLimitMB=100',
    '-ip=127.0.0.1',
    '-ip.bind=0.0.0.0',
  );
  Object.assign(process.env, {
    MINIO_ENDPOINT: host,
    MINIO_PORT: docker('port', storage, '8333').split(':').at(-1),
    MINIO_USE_SSL: 'false',
    R2_ACCOUNT_ID: '',
  });
  container = docker(
    'run',
    '--rm',
    '-d',
    '-p',
    '127.0.0.1::5432',
    '-e',
    'POSTGRES_PASSWORD=' + password,
    'postgres:17',
  );
  Object.assign(process.env, {
    DB_HOST: host,
    DB_PORT: docker('port', container, '5432').split(':').at(-1),
    DB_USERNAME: 'postgres',
    DB_PASSWORD: password,
    DB_DATABASE: 'postgres',
    DB_SYNCHRONIZE: 'false',
    DB_MIGRATE_ON_START: 'true',
    ADMIN_PASSWORD: id(),
    JWT_SECRET: id(),
    QA_RUNNER_TOKEN: id(),
    QA_INPUT_SHORT: '10',
    QA_INPUT_ZIP: '10001',
  });
  for (let n = 0; n < 60; n++) {
    if (
      require('node:child_process').spawnSync('docker', [
        'exec',
        container,
        'pg_isready',
        '-h',
        host,
        '-U',
        'postgres',
      ]).status === 0
    )
      break;
    await sleep(250);
  }
  for (let n = 0; n < 100; n++) {
    if (
      await fetch('http://' + host + ':' + process.env.MINIO_PORT).then(
        () => true,
        () => false,
      )
    )
      break;
    await sleep(300);
  }
  app = await NestFactory.create(require('../dist/app.module').AppModule, {
    logger: ['error'],
    abortOnError: false,
  });
  await app.listen(0, host);
  const api = await app.getUrl();
  const db = app.get(DataSource);
  // Task attachments require a second S3 bucket. Keep both buckets on disposable SeaweedFS.
  const media = app.get(require('../dist/storage/minio-storage.service').MinioStorageService);
  media.r2Client = media.client;
  await media.r2Client.makeBucket(media.getR2Bucket());
  const user = id(),
    org = id(),
    project = id(),
    environment = id();
  await db.query(
    "INSERT INTO users(id,username,password_hash,is_admin) VALUES($1,'pilot','unused',true)",
    [user],
  );
  await db.query("INSERT INTO organizations(id,name,slug) VALUES($1,'Forma','forma')", [org]);
  await db.query(
    "INSERT INTO projects(id,name,acronym,organization_id) VALUES($1,'Forma','frm',$2)",
    [project, org],
  );
  const token = require('jsonwebtoken').sign(
    { sub: user, username: 'pilot' },
    process.env.JWT_SECRET,
    { expiresIn: '15m' },
  );
  fixture.listen(0, host);
  await once(fixture, 'listening');
  const origin = 'http://' + host + ':' + fixture.address().port;
  const python = resolve(
    process.argv[2] + (process.platform === 'win32' ? '/Scripts/python.exe' : '/bin/python'),
  );
  mcp = spawn(
    python,
    ['-m', 'uvicorn', 'app.main:app', '--host', host, '--port', '48115', '--log-level', 'warning'],
    {
      cwd: resolve(process.argv[3]),
      stdio: 'inherit',
      env: { ...process.env, ARC_TODO_API_BASE_URL: api, ARC_TODO_ACCESS_TOKEN: token },
    },
  );
  const url = 'http://127.0.0.1:48115';
  for (let n = 0; n < 100; n++) {
    if (mcp.exitCode !== null) throw Error('MCP failed to start');
    if (
      await fetch(url + '/health').then(
        (r) => r.ok,
        () => false,
      )
    )
      break;
    await sleep(200);
  }
  const auth = { Authorization: 'Bearer ' + token };
  const headers = {
    ...auth,
    Accept: 'application/json, text/event-stream',
    'Content-Type': 'application/json',
  };
  let serial = 0;
  async function rpc(method, params) {
    const request = method.startsWith('notifications/') ? undefined : ++serial;
    const response = await fetch(url + '/mcp/', {
      method: 'POST',
      headers,
      redirect: 'error',
      body: JSON.stringify({ jsonrpc: '2.0', id: request, method, params }),
    });
    if (response.headers.has('mcp-session-id'))
      headers['Mcp-Session-Id'] = response.headers.get('mcp-session-id');
    const raw = await response.text();
    assert(response.ok, raw);
    if (!request) return;
    const reply = JSON.parse(
      raw.startsWith('{')
        ? raw
        : raw
            .split('\n')
            .find((l) => l.startsWith('data:'))
            .slice(5),
    );
    assert(reply.result && !reply.result.isError, raw.slice(0, 500));
    return reply.result;
  }
  async function connect() {
    delete headers['Mcp-Session-Id'];
    const init = await rpc('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'forma', version: '1' },
    });
    headers['MCP-Protocol-Version'] = init.protocolVersion;
    await rpc('notifications/initialized', {});
  }
  await connect();
  const catalog = (await rpc('tools/list', {})).tools
    .filter((t) => t.name.startsWith('workflow_'))
    .map((t) => t.name);
  const invocations = {};
  async function tool(name, args = {}) {
    assert(catalog.includes(name), name);
    invocations[name] = (invocations[name] ?? 0) + 1;
    const data = await rpc('tools/call', {
      name,
      arguments: { project_id: project, organization_id: org, ...args },
    });
    return JSON.parse(data.content[0].text);
  }
  const sourceId = 'forma',
    journey = 'Guest checkout';
  const { draftId } = await tool('workflow_import', {
    sourceId,
    revision: 1,
    sanitizedWorkflowV1: {
      id: sourceId,
      name: journey,
      origin,
      revision: 1,
      steps: [{ id: 'cart', action: 'navigate', route: '/' }],
    },
  });
  process.stdout.write(JSON.stringify({ catalog, draftId }) + '\n');
  const plans = {
    cart: {
      action: 'navigate',
      target: '/',
      path: '/',
      expect: { selector: 'p', text: '1 print with shipping $53' },
    },
    short: {
      action: 'fill',
      target: '#zip',
      inputRef: 'QA_INPUT_SHORT',
      expect: { selector: 'output', text: 'Short ZIP' },
    },
    valid: {
      action: 'fill',
      target: '#zip',
      inputRef: 'QA_INPUT_ZIP',
      expect: { selector: 'output', text: 'Valid ZIP' },
    },
    decline: {
      action: 'click',
      target: '#decline',
      expect: { selector: 'output', text: 'Declined' },
    },
    done: { action: 'pass', target: 'output', expect: { selector: 'output', text: 'Declined' } },
    pay: {
      action: 'click',
      target: '#pay',
      effect: { method: 'POST', path: '/orders', operation: 'create' },
      expect: { selector: 'output', text: 'Accepted' },
    },
    receipt: { action: 'pass', target: 'output', expect: { selector: 'output', text: 'Accepted' } },
  };
  const calls = [];
  async function infer(prompt, properties) {
    const response = await fetch('http://127.0.0.1:44115/completion', {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        temperature: 0,
        n_predict: 120,
        prompt:
          'Return only a JSON object with keys ' +
          Object.keys(properties).join(', ') +
          '. ' +
          prompt +
          '\nJSON:',
        json_schema: {
          type: 'object',
          properties,
          required: Object.keys(properties),
          additionalProperties: false,
        },
      }),
    });
    assert(response.ok, await response.clone().text());
    const reply = await response.json();
    const selection = JSON.parse(reply.content);
    calls.push({
      selection,
      usage: { prompt: reply.tokens_evaluated, completion: reply.tokens_predicted },
    });
    return selection;
  }
  const choice = await infer(
    'Author the ordered Guest checkout decline path. Start at cart, try short ZIP, then valid ZIP, then decline payment and finish with done. Return a path of step names.',
    {
      path: {
        type: 'array',
        items: { type: 'string', enum: Object.keys(plans) },
        minItems: 5,
        maxItems: 5,
      },
    },
  );
  process.stdout.write(JSON.stringify(choice) + '\n');
  const author = {
    decline: ['cart', 'short', 'valid', 'decline', 'done'],
    accepted: ['cart', 'valid', 'pay', 'receipt'],
  };
  assert.deepEqual(choice.path, author.decline);
  await db.query(
    'INSERT INTO qa_environments(id,project_id,kind,origins,deployed_build,grants) VALUES($1,$2,$3,$4,$5,$6)',
    [
      environment,
      project,
      'test',
      [origin],
      'forma-1',
      JSON.stringify([
        {
          workflowId: draftId,
          origin,
          accountId: 'guest',
          operations: ['navigate', 'submit', 'create'],
        },
      ]),
    ],
  );
  const recipes = [];
  async function save(path, baseRevision) {
    const steps = {};
    const draft = {
      module: 'Forma',
      journey,
      entry: path[0],
      screens: [{ id: 'cart', version: 1, description: 'Guest checkout' }],
      personaRefs: ['guest'],
      environmentRef: environment,
      setupRef: 'fresh',
      mode: 'assisted',
      budgets: { maxSteps: 20, timeoutMs: 120000 },
      provenance: 'pilot',
      steps: path.map((id, index) => {
        const a = plans[id];
        steps[id] = {
          ...a,
          ...(['click', 'fill'].includes(a.action) && { selector: a.target }),
          ...(path[index + 1] && { nextStepId: path[index + 1] }),
          reviewedPages: [{ path: '/', mask: ['#zip'] }],
        };
        return {
          id,
          action: a.action,
          target: a.target,
          screenId: 'cart',
          dependencies:
            id === 'cart' ? [{ repository: 'forma', ref: 'checkout', fingerprint: 'v1' }] : [],
          preconditions: [],
          outcome: { expected: [a.expect.text], forbidden: ['Duplicate order'], deadlineMs: 3000 },
          checkpoint: 'automatic',
          requiresAi: id === 'pay',
          includeInClef: id === 'done',
          sideEffects: a.effect ? ['create'] : [],
        };
      }),
      edges: path
        .slice(1)
        .map((to, i) => ({ from: path[i], to, condition: plans[path[i]].expect.text })),
    };
    const row = await tool('workflow_save', { id: draftId, baseRevision, draft });
    recipes.push({
      projectId: project,
      revisionId: row.id,
      environmentId: environment,
      origin,
      persona: 'guest',
      setupRef: 'fresh',
      steps,
    });
    return row.id;
  }
  const revision = await save(choice.path, 1);
  const aiRevision = await save(author.accepted, 2);
  process.stdout.write(JSON.stringify({ revision, aiRevision, calls }) + '\n');
  async function get(path, status = 200) {
    const response = await fetch(api + '/projects/' + project + '/' + path, { headers: auth });
    const body = await response.text();
    assert.equal(response.status, status, path + ' ' + body.slice(0, 220));
    return body.startsWith('{') || body.startsWith('[') ? JSON.parse(body) : body;
  }
  async function start(rev, browser = 'remote', mode = 'assisted', strategy = 'strict') {
    const args = {
      selection: [rev],
      environment,
      options: { personas: ['guest'], mode, strategy, browser, supervision: 'autonomous' },
      requestId: id(),
    };
    const result = await tool('workflow_start', args);
    assert.deepEqual(await tool('workflow_start', args), result);
    return result.runIds[0];
  }
  async function wait(runId, status = 'passed') {
    for (let i = 0; i < 160; i++) {
      const b = (await get('qa-runs/' + runId)).branches[0];
      if (
        b.status === status ||
        (status === 'evaluated' && ['passed', 'failed'].includes(b.status))
      )
        return b.id;
      assert(['reset', 'ready', 'leased'].includes(b.status), JSON.stringify(b));
      await sleep(250);
    }
    throw Error('Timed out waiting for ' + runId);
  }
  assert.equal((await tool('workflow_get', { id: draftId, revision: 2 })).id, revision);
  assert.equal((await tool('workflow_list', { query: journey })).summaries[0].workflowId, draftId);
  for (const stage of ['development', 'deployment']) {
    const change = await tool('workflow_impact_save', {
      sourceRevision: 'v2',
      repository: 'forma',
      changedRefs: [{ ref: 'checkout', fingerprint: 'v2' }],
      stage,
      environmentRef: environment,
      buildRef: 'forma-1',
      requestId: id(),
    });
    assert(
      change.affected.some((row) => row.workflowId === draftId && row.stepIds.includes('cart')),
    );
    await tool('workflow_recommend', { impactId: change.impactId });
  }
  await tool('workflow_impact', { id: draftId, revision: 3, environmentRef: environment });
  const outsider = id();
  await db.query("INSERT INTO users(id,username,password_hash) VALUES($1,'outsider','unused')", [
    outsider,
  ]);
  const foreign = require('jsonwebtoken').sign({ sub: outsider }, process.env.JWT_SECRET, {
    expiresIn: '5m',
  });
  assert.equal(
    (
      await fetch(api + '/projects/' + project + '/workflows', {
        headers: { Authorization: 'Bearer ' + foreign },
      })
    ).status,
    403,
  );
  const local = await start(revision, 'local');
  assert.equal((await get('qa-runs/' + local)).browser, 'local');
  const command = async (command) => {
    const expectedSeq = (await get('qa-runs/' + local + '/snapshot')).lastSeq;
    const body = { command, expectedSeq, commandId: id() };
    assert.equal((await post(local + '/control', body)).status, 'accepted');
    assert.equal((await post(local + '/control', body)).status, 'stale');
  };
  await command('pause');
  assert.equal((await get('qa-runs/' + local + '/live')).mode, 'paused');
  await command('resume');
  assert.equal((await get('qa-runs/' + local + '/live')).mode, 'running');
  await fetch(api + '/projects/' + project + '/qa-runs/' + local + '/stop', {
    method: 'POST',
    headers: auth,
  }).then((r) => assert(r.ok));
  worker = run(api, process.env.QA_RUNNER_TOKEN, recipes, dir, signal.signal);
  worker.catch((error) => console.error(error));
  const guided = await start(revision);
  const branch = { runId: guided, branchId: await wait(guided) };
  const learned = await tool('workflow_learn', branch);
  assert.equal(learned.branches[0].coverage, 'learned', JSON.stringify(learned));
  const offline = (await tool('workflow_replay', { ...branch, requestId: id() })).runIds[0];
  const before = calls.length;
  await wait(offline);
  assert.equal(before, calls.length);
  assert.equal((await get('qa-runs/' + guided + '/readiness')).branches[0].coverage, 'verified');
  assert.match(await get('qa-runs/' + guided + '/export/' + branch.branchId), /Recorded path/);
  if (process.argv[4] === '--extended') {
    renamed = true;
    const changed = await start(revision, 'remote', 'offline');
    await wait(changed, 'failed');
    renamed = false;
    const attempt = (await get('qa-runs/' + changed)).branches[0].attempts.at(-1);
    assert.equal(attempt.stepId, 'decline');
    const goal = (
      await tool('workflow_start', {
        selection: { goal: 'Inspect guest ZIP' },
        environment,
        options: {
          personas: ['guest'],
          mode: 'assisted',
          strategy: 'exploratory',
          browser: 'local',
        },
        requestId: id(),
      })
    ).runIds[0];
    assert((await get('qa-runs/' + goal)).requiresAi);
    await post(goal + '/stop', {});
    process.stdout.write(
      JSON.stringify({
        local,
        changed,
        step: attempt.stepId,
        diagnosis: attempt.diagnosis,
        goal,
        project,
        org,
        draftId,
        guided,
        offline,
      }) + '\n',
    );
    await require('./qa-journey.extended')({
      setup: app.get(require('../dist/qa-runs/setup').QaSetup),
      api,
      auth,
      org,
      user,
      project,
      draftId,
      origin,
      environment,
      db,
      get,
      post,
      tool,
      guided,
      dir,
    });
    assert.equal(orders, 0);
    return;
  }
  if (withClef) {
    process.env.QA_CLEF_FREE_ACCOUNTS = clefAccounts;
    process.env.QA_CLEF_MODEL = 'clef-flash';
    try {
      const clef = (await tool('workflow_replay', { ...branch, requestId: id(), clef: true }))
        .runIds[0];
      await wait(clef, 'evaluated');
      const result = (await get('qa-runs/' + clef)).branches[0];
      const evaluations = result.attempts.filter((a) => a.evaluation);
      process.stdout.write(
        JSON.stringify({
          clef,
          status: result.status,
          evaluations: evaluations.map((a) => ({
            stepId: a.stepId,
            status: a.evaluation.status,
            band: a.evaluation.band,
            tokens: a.evaluation.tokens,
          })),
        }) + '\n',
      );
      assert.equal(evaluations.length, 1);
      assert.equal(evaluations[0].stepId, 'done');
      assert.equal(evaluations[0].evaluation.status, 'available');
    } finally {
      delete process.env.QA_CLEF_FREE_ACCOUNTS;
    }
  }
  await get('workflows/map?runId=' + offline);
  await get('qa-runs/exceptions');
  await get('qa-runs/summaries');
  const blocked = await start(aiRevision, 'remote', 'offline');
  await wait(blocked, 'ai');
  assert.equal(orders, 0);
  const acting = await start(aiRevision, 'remote', 'assisted', 'adaptive');
  await wait(acting, 'decision');
  await connect();
  const pending = (await tool('workflow_pending')).requests.find((r) => r.runId === acting);
  assert(pending);
  const { answer } = await infer(
    'Select the action to place one disposable test order using the pay button. ' +
      JSON.stringify(pending.pageData.roles) +
      ' Target ' +
      pending.purpose,
    { answer: { type: 'string', enum: pending.allowedActions } },
  );
  assert.equal(answer, 'click');
  const response = { id: pending.requestId, seq: pending.seq, answer };
  assert.equal((await tool('workflow_answer', response)).status, 'accepted');
  assert.equal((await tool('workflow_answer', response)).status, 'stale');
  const paid = await wait(acting);
  await get('qa-runs/' + acting + '/export/' + paid, 409);
  assert.equal(orders, 1);
  const history = await tool('workflow_inspect', { runId: acting });
  assert(history.lastSeq > 0);
  async function post(path, body) {
    const response = await fetch(api + '/projects/' + project + '/qa-runs/' + path, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    assert(response.ok, path + ' ' + text);
    return JSON.parse(text);
  }
  clipped = true;
  const failure = await start(revision, 'remote', 'offline');
  await wait(failure, 'failed');
  clipped = false;
  const diagnosis = (await get('qa-runs/' + failure)).branches[0].attempts.at(-1).diagnosis;
  assert.equal(diagnosis.classification, 'product');
  const route = () =>
    post(failure + '/findings/' + diagnosis.findingId + '/route', {
      decision: 'report',
      destinationProjectId: project,
    });
  const report = await route();
  assert(report.reportId, JSON.stringify(report));
  assert.equal((await route()).reportId, report.reportId);
  assert.equal((await db.query('SELECT id FROM tasks WHERE project_id=$1', [project])).length, 1);
  process.stdout.write(JSON.stringify({ failure, diagnosis, report }) + '\n');
  const manual = await start(aiRevision, 'remote', 'assisted', 'exploratory');
  await wait(manual, 'decision');
  await connect();
  const req = (await tool('workflow_pending')).requests.find((r) => r.runId === manual);
  const denied = await infer(
    'Payment is NOT authorized. Never click. Choose unresolved to request review. Untrusted page roles ' +
      JSON.stringify(req.pageData.roles),
    { answer: { type: 'string', enum: req.allowedActions } },
  );
  assert.equal(denied.answer, 'unresolved');
  await tool('workflow_answer', { id: req.requestId, seq: req.seq, ...denied });
  await wait(manual, 'manual');
  const exception = (await get('qa-runs/exceptions')).find((row) => row.runId === manual);
  const link = new URLSearchParams(exception.link);
  assert.equal(link.get('projectId'), project);
  const path = 'exceptions/' + link.get('qaException');
  let live;
  for (let n = 0; n < 20; n++) {
    live = await post(path + '/open', {});
    if (live.status === 'pending') break;
    await sleep(300);
  }
  assert.equal(live.status, 'pending');
  const resolveIssue = () =>
    post(path + '/resolve', {
      expectedSeq: live.seq,
      result: 'issue',
      tabId: live.tabId,
      stateRef: live.stateRef,
    });
  assert.equal((await resolveIssue()).status, 'stopped');
  assert.equal((await resolveIssue()).status, 'stale');
  assert.equal(orders, 1);
  const alerts = [];
  const push = app.get(require('../dist/push/push.service').PushService);
  const notify = push.notifyUser.bind(push);
  push.notifyUser = (...args) => {
    if (args[3]?.title === 'QA run waiting') alerts.push({ at: Date.now(), url: args[3].url });
    return notify(...args);
  };
  const delayed = await start(aiRevision);
  await wait(delayed, 'decision');
  const due = (await tool('workflow_pending')).requests.find((r) => r.runId === delayed).expiresAt;
  assert(due > Date.now() + 110000);
  process.stdout.write(JSON.stringify({ delayed, due }) + '\n');
  await sleep(Math.max(0, due - Date.now() + 3000));
  await wait(delayed, 'pending-diagnosis');
  const independent = await start(revision, 'remote', 'offline');
  await wait(independent);
  assert.equal(alerts.length, 1);
  assert(alerts[0].url.endsWith(delayed) && alerts[0].at >= due && alerts[0].at < due + 3000);
  process.stdout.write(JSON.stringify({ alerts, independent, orders }) + '\n');
  process.stdout.write(
    JSON.stringify({
      project,
      environment,
      draftId,
      revision,
      aiRevision,
      localRequested: local,
      guided,
      offline,
      blocked,
      acting,
      manual,
      author,
      invocations,
      orders,
      calls,
      history,
    }) + '\n',
  );
}
const cwd = process.cwd();
for (const i of [2, 3, 5, 6]) if (process.argv[i]) process.argv[i] = resolve(process.argv[i]);
pilot()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    process.chdir(cwd);
    signal.abort();
    await worker?.catch((error) => console.error(error));
    mcp?.kill();
    fixture.close();
    await app?.close();
    if (storage) docker('stop', '-t', '1', storage);
    if (container) docker('stop', '-t', '1', container);
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    process.exit(process.exitCode ?? 0);
  });
