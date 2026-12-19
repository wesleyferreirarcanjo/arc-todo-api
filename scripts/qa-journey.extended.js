const assert = require('node:assert/strict');
const { randomUUID: id } = require('node:crypto');
const { chromium } = require('playwright');
const { join } = require('node:path');
const output = (value) => process.stdout.write(JSON.stringify(value) + '\n');

module.exports = async ({
  setup,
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
}) => {
  const [web, ext] = process.argv.slice(5);
  const { build } = require(join(web, 'node_modules/esbuild'));
  const bundle = async (resolveDir, contents, plugins = []) =>
    (
      await build({
        stdin: { resolveDir, contents, loader: 'tsx' },
        define: {
          'import.meta.env.VITE_API_BASE_URL': '"http://localhost:3000"',
          'import.meta.env.DEV': 'false',
          'process.env.NODE_ENV': '"production"',
        },
        bundle: true,
        write: false,
        jsx: 'automatic',
        outfile: 'app.js',
        loader: { '.json': 'text', '.woff2': 'dataurl', '.svg': 'dataurl', '.png': 'dataurl' },
        plugins,
      })
    ).outputFiles;
  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      reducedMotion: 'reduce',
    });
    const files = await bundle(
      web,
      `import {createRoot} from 'react-dom/client';import './src/index.css';import Project from './src/pages/ProjectWorkflowsPage';import {BrowserRouter,Routes,Route} from 'react-router-dom';import {WorkspaceProvider} from './src/context/WorkspaceContext';createRoot(document.querySelector('#root')).render(<BrowserRouter><Routes><Route path="/organizations/:orgId/projects/:projectId/workflows" element={<WorkspaceProvider><Project/></WorkspaceProvider>}/></Routes></BrowserRouter>)`,
    );
    const paths = [];
    await ctx.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.origin === origin) return route.continue();
      if (url.origin === 'http://localhost:3000') {
        const res = await fetch(api + url.pathname + url.search, {
          method: route.request().method(),
          headers: { ...auth, 'content-type': 'application/json' },
          body: route.request().postData() ?? undefined,
        });
        paths.push([url.pathname, res.status]);
        return route.fulfill({
          status: res.status,
          headers: {
            'Access-Control-Allow-Origin': '*',
            'content-type': res.headers.get('content-type') || 'application/json',
          },
          body: Buffer.from(await res.arrayBuffer()),
        });
      }
      if (url.origin !== 'http://localhost:5173') return route.abort();
      if (url.pathname === '/app.js' || url.pathname === '/app.css')
        return route.fulfill({
          contentType: url.pathname.endsWith('.js') ? 'application/javascript' : 'text/css',
          body: files.find((f) => f.path.endsWith(url.pathname.slice(1))).text,
        });
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><link rel="stylesheet" href="/app.css"><div id="root"></div><script src="/app.js"></script>',
      });
    });
    const page = await ctx.newPage();
    page.setDefaultTimeout(6000);
    const nav = [];
    await page.goto(
      'http://localhost:5173/organizations/' +
        org +
        '/projects/' +
        project +
        '/workflows?view=map&workflow=' +
        draftId +
        '&revision=2&run=' +
        guided,
    );
    for (const view of ['map', 'library', 'workflow', 'impact', 'live', 'offline', 'findings']) {
      if (view === 'impact')
        await page.getByRole('button', { name: 'Inspect change' }).first().click();
      else if (view !== 'map')
        await page
          .locator('.wf-nav nav a')
          .filter({ hasText: new RegExp('^' + view + '$', 'i') })
          .click();
      await page.waitForURL((u) => u.searchParams.get('view') === view);
      const markers = {
        map: '.wf-body:not([hidden]) h1',
        library: '.wf-library article',
        workflow: '.wf-inspection',
        impact: '.wf-impact',
        live: 'text=Step 5 of 5',
        offline: '.wf-offline h1',
        findings: 'text=No findings recorded',
      };
      await page.locator(markers[view]).first().waitFor();
      const query = new URL(page.url()).searchParams;
      nav.push(new URL(page.url()).pathname + new URL(page.url()).search);
      output({
        view,
        text: (await page.locator('main').innerText()).slice(0, 110),
        url: nav.at(-1),
      });
      assert.equal(query.get('run'), guided);
      assert.equal(query.get('workflow'), draftId);
      assert.equal(query.get('revision'), '2');
    }
    await page.reload();
    await page.locator('.wf-nav nav a[aria-current="page"]').waitFor();
    await page.getByText('No findings recorded').waitFor();
    assert.deepEqual(
      paths.filter((p) => p[1] >= 400),
      [],
    );
    output({ nav, requests: paths.length, errors: paths.filter((p) => p[1] >= 400) });
    await page.close();
    const localDraft = (await get('workflows/' + draftId + '/revisions/2')).draft;
    localDraft.setupRef = 'guest';
    localDraft.entry = 'decline';
    localDraft.steps = localDraft.steps.slice(-2);
    localDraft.edges = localDraft.edges.slice(-1);
    const pin = await tool('workflow_save', { id: draftId, baseRevision: 3, draft: localDraft });
    const sourceBinding = 'task/forma-guest';
    const local = (
      await post('', {
        revisionRefs: [pin.id],
        environmentRef: environment,
        personas: ['guest'],
        mode: 'assisted',
        strategy: 'strict',
        browser: 'local',
        sourceBinding,
        requestId: id(),
      })
    ).runIds[0];
    const tab = await ctx.newPage();
    await tab.goto(origin);
    // Headless shell has no extension runtime. Bridge its tab and message APIs to the real content handler.
    const code = await bundle(
      ext,
      `
import {arcWorkflowStep} from './src/agent/tools/arc/workflow-step';
import {getDefaultWorkflowStore,saveWorkflowRevision} from './src/workflows/model';
import {attachWorkflowContentBridge} from './src/workflows/content-recorder';
attachWorkflowContentBridge();
window.step=async({user,draftId})=>{
const step={id:'decline',action:'click',role:'button',name:'Decline',route:'/',locator:{id:'decline'}};
await saveWorkflowRevision(getDefaultWorkflowStore(),{id:draftId,revision:4,name:'Guest checkout',origin:location.origin,steps:[step]});
return arcWorkflowStep({workflow_id:draftId,revision:4,stepIndex:0,tabId:7},{
browserId:'device',callerUserId:user,workflowConsent:()=>true,ownsTab:n=>n===7,
arcApi:{sessionGet:async()=>({'arcTodo.token':'fixture','arcTodo.apiBase':'http://localhost:3000'}),sessionRemove:async()=>{},fetch:window.fetch.bind(window)},
chromeApi:{tabs:{get:async()=>({id:7,url:location.href,windowId:1})}},
arcBackground:{dispatch:msg=>window.receive({...msg,type:'workflow.content.executeStep'})}
});
};`,
      [
        {
          name: 'runtime',
          setup(b) {
            b.onResolve({ filter: /^webextension-polyfill$/ }, () => ({
              path: 'runtime',
              namespace: 'adapter',
            }));
            b.onLoad({ filter: /.*/, namespace: 'adapter' }, () => ({
              contents: 'export default {runtime:{onMessage:{addListener:f=>window.receive=f}}}',
            }));
          },
        },
      ],
    );
    await tab.addScriptTag({ content: code[0].text });
    const result = await tab.evaluate((data) => window.step(data), { user, draftId });
    output({ local, result, paths: paths.slice(-7) });
    assert.equal(result.status, 'executed');
    assert.equal(await tab.locator('output').innerText(), 'Declined');
    const snapshot = await get('qa-runs/' + local + '/snapshot');
    assert.equal(snapshot.state.sourceBinding, sourceBinding);
    assert.equal(snapshot.events.at(-1).outcome, 'passed');
    await post(local + '/stop', {});
    output({ local, sourceBinding, seq: snapshot.lastSeq, content: 'Declined' });
    await db.query("UPDATE qa_environments SET kind='production' WHERE id=$1", [environment]);
    const production = (
      await post('', {
        revisionRefs: [pin.id],
        environmentRef: environment,
        personas: ['guest'],
        mode: 'assisted',
        strategy: 'strict',
        browser: 'local',
        requestId: id(),
      })
    ).runIds[0];
    const request = async (path, data) => {
      const res = await fetch(api + '/qa-runs/local/' + path, {
        method: 'POST',
        headers: { ...auth, 'content-type': 'application/json' },
        body: JSON.stringify({ worker: 'local:policy:8', ...data }),
      });
      assert(res.ok, path + ' ' + res.status);
      return res.json();
    };
    const claim = () =>
      request('claim', {
        capabilities: ['local', 'assisted'],
        target: { workflowId: draftId, revision: 4, runId: production, stepIndex: 0 },
      });
    const scope = (j) => ({ leaseId: j.leaseId, branchId: j.branchId, expectedSeq: j.seq });
    await request(production + '/advance', { ...scope(await claim()), result: 'reset' });
    const lease = await claim();
    const authorize = (operation) =>
      request(production + '/authorize', {
        ...scope(lease),
        operation,
        consequence: 'decline',
        observation: {
          origin,
          tabId: '8',
          target: 'decline',
          state: 'ready',
          manual: false,
          consent: true,
        },
      });
    const challenge = await authorize('submit');
    const denied = await authorize('delete');
    assert.equal(challenge.decision, 'challenge');
    assert.equal(denied.decision, 'deny');
    await post(production + '/stop', {});
    output({ production, challenge: challenge.decision, denied: denied.decision });
    // Only the replacement API process may recover the crashed child's ledger.
    setup.onModuleDestroy();
    await restartFixture({
      db,
      project,
      draftId,
      environment,
      dir,
      auth,
      post,
      get,
      tool,
      draft: localDraft,
    });
  } finally {
    await browser.close();
    await require(join(web, 'node_modules/esbuild')).stop();
  }
};
// A separate API process dies after the gateway removes its owned record but before commit.
async function restartFixture({
  db,
  project,
  draftId,
  environment,
  dir,
  auth,
  post,
  get,
  tool,
  draft,
}) {
  const { execFileSync, fork } = require('node:child_process');
  const { once } = require('node:events');
  const { readFileSync, mkdirSync, writeFileSync } = require('node:fs');
  const openssl = process.env.OPENSSL_BIN || 'openssl';
  execFileSync(
    openssl,
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      'key.pem',
      '-out',
      'cert.pem',
      '-days',
      '1',
      '-subj',
      '/CN=localhost',
      '-addext',
      'subjectAltName=IP:127.0.0.1',
    ],
    { stdio: 'pipe' },
  );
  let record,
    child,
    removals = 0;
  const server = require('node:https').createServer(
    { key: readFileSync('key.pem'), cert: readFileSync('cert.pem') },
    async (req, res) => {
      const { action, method, key, runId, environmentRef, handle } =
        await require('node:stream/consumers').json(req);
      if (action === 'validate')
        return res.end(JSON.stringify({ approved: true, routine: 'cart', method }));
      if (action === 'prepare') record = { key, runId, environmentRef, id: id() };
      if (action === 'remove') {
        assert.equal(record.id, handle);
        assert.equal(record.runId, runId);
        record = null;
        removals++;
        child.kill();
        return;
      }
      res.end(JSON.stringify(record ?? null));
    },
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const origin = 'https://127.0.0.1:' + server.address().port;
    const folder = join(dir, '.okf', 'test', project, environment);
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, 'cart.json'),
      JSON.stringify({
        origin,
        account: 'guest',
        resources: [{ name: 'cart', routine: 'cart', method: 'api', count: 1, cleanup: 'remove' }],
      }),
    );
    await db.query('UPDATE qa_environments SET kind=$1,origins=$2,grants=$3 WHERE id=$4', [
      'test',
      [origin],
      JSON.stringify([
        {
          origin,
          accountId: 'guest',
          workflowId: draftId,
          operations: ['setup', 'create', 'delete'],
        },
      ]),
      environment,
    ]);
    const pin = await tool('workflow_save', {
      id: draftId,
      baseRevision: 4,
      draft: { ...draft, setupRef: 'cart' },
    });
    const run = (
      await post('', {
        revisionRefs: [pin.id],
        environmentRef: environment,
        personas: ['guest'],
        mode: 'assisted',
        strategy: 'strict',
        browser: 'local',
        requestId: id(),
      })
    ).runIds[0];
    function boot() {
      return fork(__filename, [], {
        env: { ...process.env, NODE_EXTRA_CA_CERTS: join(dir, 'cert.pem') },
        stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
      });
    }
    child = boot();
    const [base] = await once(child, 'message', { signal: AbortSignal.timeout(30000) });
    const claim = await fetch(base + '/qa-runs/local/claim', {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({
        worker: 'local:pilot:7',
        capabilities: ['local', 'assisted'],
        target: { workflowId: draftId, revision: 5, stepIndex: 0, runId: run },
      }),
    });
    assert(claim.ok);
    assert.deepEqual((await claim.json()).fixtureHandles, [record.id]);
    const death = once(child, 'exit', { signal: AbortSignal.timeout(10000) });
    await assert.rejects(
      fetch(base + '/projects/' + project + '/qa-runs/' + run + '/stop', {
        method: 'POST',
        headers: auth,
      }),
    );
    await death;
    const status = async () =>
      (await db.query('SELECT status FROM qa_fixture_ledger WHERE run_id=$1', [run]))[0].status;
    assert.equal(await status(), 'owned', 'Ledger must remain owned after the crash');
    child = boot();
    const [recovered] = await once(child, 'message', { signal: AbortSignal.timeout(30000) });
    assert(recovered);
    assert.equal(await status(), 'removed', 'Replacement API must reconcile the ledger');
    assert.equal(removals, 1, 'Recovery must not repeat gateway removal');
    assert.equal(
      (await get('qa-runs/' + run)).branches[0].status,
      'stopped',
      'Recovered branch must remain stopped',
    );
    output({ run, crash: 'after removal before commit', recovered: 'removed', removals });
  } finally {
    if (child?.exitCode === null && child.signalCode === null) {
      const done = once(child, 'exit');
      child.kill();
      await done;
    }
    server.close();
  }
}
if (require.main === module && process.send) {
  (async () => {
    const app = await require('@nestjs/core').NestFactory.create(
      require('../dist/app.module').AppModule,
      { logger: ['error'] },
    );
    await app.listen(0, '127.0.0.1');
    await app.get(require('../dist/qa-runs/setup').QaSetup).recover();
    process.send(await app.getUrl());
  })();
}
