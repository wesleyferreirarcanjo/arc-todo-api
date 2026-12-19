const assert = require('node:assert/strict');
const http = require('node:http');
const { mkdtemp, rm, readFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { startBrowser } = require('../dist/qa-worker/browser');
const { run } = require('../dist/qa-worker/main');
const { preflight } = require('../dist/qa-worker/recipe');
const { dispatch } = require('../dist/qa-worker/dispatch');

async function check() {
  let orders = 0,
    leaked = 0,
    inference = 0,
    denied = false;
  const fixture = http.createServer((req, res) => {
    if (req.url === '/error') return res.writeHead(500).end('synthetic-secret');
    if (req.url === '/orders') {
      orders++;
      return res.end('ok');
    }
    if (req.url === '/model') inference++;
    if (req.url === '/redirect')
      return res
        .writeHead(302, { location: 'http://localhost:' + fixture.address().port + '/model' })
        .end();
    if (req.headers.cookie) leaked++;
    res.setHeader('Set-Cookie', 'session=synthetic-secret');
    res.setHeader('Content-Type', 'text/html');
    res.end(`<title>Forma Guest</title><button onclick="fetch('/orders',{method:'POST'}).then(()=>{document.querySelector('p').innerText='Ordered';document.body.className='done'})">Checkout</button>
      <p>Ready</p>${req.url === '/covered' ? '<style>body:not(.done) div{display:none}</style><div style="position:fixed;inset:35px 0 0;background:white"></div>' : ''}`);
  });
  await new Promise((resolve) => fixture.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + fixture.address().port;
  const dir = await mkdtemp(join(tmpdir(), 'arc-worker-'));
  const browser = await startBrowser();
  const job = {
    runId: 'run',
    branchId: 'guest',
    projectId: 'p',
    revisionId: 'r',
    setupRef: 'fresh',
    persona: 'guest',
    environment: { id: 'test', origins: [origin], kind: 'test' },
    seq: 1,
    until: Date.now() + 60000,
    mode: 'offline',
    leaseId: 'lease',
  };
  const authorize = async () => !denied;
  const open = { action: 'navigate', target: 'home', path: '/', expect: { selector: 'p', text: 'Ready' } };
  const submit = {
    action: 'click',
    target: 'button',
    selector: 'button',
    effect: { method: 'POST', path: '/orders', operation: 'create' },
    expect: { selector: 'p', text: 'Ordered' },
  };
  const step = async (session, action) => {
    job.step = { id: 'step', action: action.action, target: action.target };
    job.seq += 2;
    return dispatch(session, job, action, authorize, dir);
  };
  try {
    for (const path of ['/', '/covered', '/redirect']) {
      const session = await browser();
      try {
        const result = await step(session, { ...open, path });
        if (path === '/redirect') {
          assert.equal(result.result, 'failed');
          continue;
        }
        assert.equal(result.result, 'passed', JSON.stringify(result));
        assert.equal(result.evidence.after,undefined);
        if (path === '/') {
          const failed = await step(session, {
            action: 'assert', expect: open.expect, check: { path: '/error', status: 200, body: 'ok' },
          });
          assert.equal(failed.comparison.httpStatus, 500);
          assert.equal(failed.comparison.ready, true);
          assert.equal(JSON.stringify(failed.comparison).includes('synthetic-secret'), false);
        }
        const outcome = await step(session, {...submit,reviewedPages:[{path:'/',mask:['button']}]});
        if(path==='/'){
          assert.ok(outcome.evidence.before.startsWith('iVBORw0KGgo'));
          assert.ok(outcome.evidence.after.startsWith('iVBORw0KGgo'));
          assert.ok(outcome.evidence.geometry.x>0);
        } else assert.equal(outcome.evidence.after,undefined);
        assert.equal(outcome.result, path === '/' ? 'passed' : 'failed', JSON.stringify(outcome));
        if (path === '/') assert.equal(orders, 1);
        else assert.deepEqual(outcome.errors, ['occluded']);
        assert.ok(
          !(await readFile(join(dir, outcome.maskedFrameRef), 'utf8')).includes('synthetic-secret'),
        );
      } finally {
        await session.close();
      }
    }
    assert.deepEqual([leaked, inference, orders], [0, 0, 2]);
    const assisted = await browser();
    try {
      await step(assisted,open);
      const aiJob = {...job, mode:'assisted', step:{id:'buy',action:'click',target:'button',requiresAi:true}};
      const decide = () => dispatch(assisted,aiJob,submit,authorize,dir);
      const initial = await decide();
      assert.equal(initial.result,'decision');
      assert.ok(initial.roles.includes('button'));
      aiJob.decision = { action:'click',state:initial.state,expiresAt:Date.now()+120000 };
      await assisted.page.evaluate(()=>document.querySelector('button').style.marginLeft='20px');
      const changed = await decide();
      assert.equal(changed.result,'decision');
      assert.equal(orders,2);
      aiJob.decision.state = changed.state;
      assert.equal((await decide()).result,'passed');
      assert.equal(orders,3);
    } finally {
      await assisted.close();
    }
    const controller = new AbortController();
    let liveTab, frames=0;
    const steps = { open, submit:{...submit,reviewedPages:[{path:'/',mask:['button']}]}, done: { action: 'pass', target: 'receipt', expect: submit.expect } };
    const recipe = { ...job, environmentId: 'test', origin, steps };
    const reviewedSteps = Object.entries(steps).map(([id, a]) => ({
      id, action:a.action, target:a.target, outcome:{expected:[a.expect.text]},
      sideEffects:a.effect ? [a.effect.operation] : [],
    }));
    assert.ok(preflight(recipe, reviewedSteps));
    for (const patch of [
      {selector:undefined}, {effect:undefined}, {effect:{...submit.effect,path:'//other.test/x'}},
      {reviewedPages:[{path:'/', mask:['']}]}, {inputRef:'QA_SECRET_PASSWORD'},
    ]) assert.equal(preflight({...recipe,steps:{...steps, submit:{...submit,...patch}}}, reviewedSteps), false);
    assert.equal(preflight({...recipe,steps:{open,submit}},reviewedSteps),false);
    const fill = {action:'fill',target:'zip',selector:'#zip',inputRef:'QA_INPUT_1129_MISSING',expect:open.expect};
    const withInput = {...recipe,revisionId:'input',steps:{...steps,fill}};
    const inputManifest = [...reviewedSteps,{id:'fill',action:'fill',target:'zip',outcome:{expected:['Ready']},sideEffects:[]}];
    assert.ok(preflight(withInput,inputManifest));
    assert.equal(preflight({...withInput,steps:{...steps,fill:{...fill,inputRef:'QA_SECRET_PASSWORD'}}},inputManifest),false);
    const jobs = [
      ['reset', {action:'reset'}, {revisionId:'stale'}],
      ['reset', {action:'reset'}, {environment:{...job.environment,kind:'production'}}],
      ['reset', {action:'reset'}, {environment:{...job.environment,origins:['https://other.test']}}],
      ['reset', {action:'reset'}, {revisionId:'input',reviewedSteps:inputManifest}],
      ['reset', {action:'reset'}],
      ...Object.entries(steps),
    ];
    const reports = [];
    const api = http.createServer(async (req, res) => {
      let data = '';
      for await (const chunk of req) data += chunk;
      const body = JSON.parse(data);
      assert.equal(req.headers.authorization, 'Bearer synthetic');
      assert.equal(body.worker, 'qa-remote-1');
      if (req.url === '/qa-runs/claim') {
        assert.deepEqual(body.capabilities.filter(c=>!c.startsWith('tab:')), ['remote', 'offline','assisted']);
        const [id, entry, override] = jobs.shift();
        res.end(
          JSON.stringify({
            ...job,
            reviewedSteps,
            ...override,
            seq: reports.length * 2 + 1,
            step: { id, action: entry.action, target: entry.target },
            fixtureHandles: ['fixture'],
          }),
        );
      } else if(req.url==='/qa-runs/run/live'){
        liveTab??=body.tabId;
        assert.equal(body.tabId,liveTab);
        if(body.frame){assert.ok(body.frame.startsWith('iVBORw0KGgo'));frames++}
        res.end('true');
      } else if (req.url === '/qa-runs/run/authorize') {
        assert.equal(body.observation.origin, origin);
        res.end(JSON.stringify({ decision: 'allow' }));
      } else {
        assert.equal(req.url, '/qa-runs/run/advance');
        reports.push(body);
        if (!jobs.length) controller.abort();
        res.end(JSON.stringify({ status: jobs.length ? 'ready' : 'passed' }));
      }
    });
    await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));
    try {
      await run(
        'http://127.0.0.1:' + api.address().port,
        'synthetic',
        [recipe, withInput],
        dir,
        controller.signal,
      );
      assert.deepEqual(
        reports.map((r) => r.observation.result),
        ['failed', 'failed', 'failed', 'failed', 'reset', 'passed', 'passed', 'passed'],
      );
      assert.ok(frames>0);
      assert.ok(reports.slice(0,4).every(r => !r.tabId));
      assert.deepEqual(reports[3].observation.errors, ['missing-input']);
      assert.deepEqual(reports[4].fixtureHandles, ['fixture']);
      assert.deepEqual([orders, leaked, inference], [4, 0, 0]);
    } finally {
      api.close();
    }
    const refused = await browser();
    denied = true;
    assert.equal((await step(refused, open)).result, 'failed');
    await refused.close();
    denied = false;
    const session = await browser();
    try {
      await step(session, open);
      const full = Object.assign(new Error('disk full'), { code: 'ENOSPC' });
      assert.deepEqual(
        (
          await dispatch(
            session,
            { ...job, step: { action: 'click', target: 'button' } },
            submit,
            authorize,
            dir,
            async () => {
              throw full;
            },
          )
        ).errors,
        ['storage-full'],
      );
      assert.equal(orders, 4);
    } finally {
      await session.close();
    }
  } finally {
    await browser.close();
    fixture.close();
    await rm(dir, { recursive: true, force: true });
  }
}
check().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
