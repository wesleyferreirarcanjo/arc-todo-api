// Offline rehearsal only. Even the pinned workflow URL is fulfilled from memory.
const assert = require('node:assert/strict');
const { randomUUID, createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { resolve } = require('node:path');
const { MessageChannel } = require('node:worker_threads');
const { chromium } = require('playwright');
const board = require('./review-inbox.self-check');
const fixture = require('./review-inbox-fixture.self-check');
const { inboxHref, inboxCheckpoint: pin } = require('../dist/qa-worker/recipe');
const { reviewContinuation } = require('../dist/qa-runs/control');
const { prepareHandoff } = require('../dist/qa-runs/review-handoff');
const { createReviewResponder } = require('../dist/qa-runs/decisions');
const { ProductIdeas } = require('../dist/tasks/product-ideas');
const { QaFinding } = require('../dist/qa-runs/finding.entity');

const webUrl = 'http://localhost:5173/';
const panelUrl = new URL('/panel', inboxHref).href;
const expected = ['card:approved', 'card:approved', 'queue:skip', 'queue:suggested', 'queue:rejected'];
function validate(report) {
  assert.equal(report.release, 'HOLD');
  assert.equal(report.humanVerdict, null);
  assert.equal(report.restored, true);
  assert.deepEqual(report.checks, ['review-inbox', 'review-inbox-fixture', 'review-preflight', 'verification-6-2']);
  for (const key of ['panel', 'web']) assert.match(report.clients[key], /^[a-f0-9]{64}$/);
  assert.deepEqual(report.browser.map(r => r.mode), ['observe', 'interact', 'observe', 'interact', 'observe']);
  assert.deepEqual(report.browser.map(r => r.entry + ':' + r.disposition), expected);
  for (const observation of report.browser) {
    assert.deepEqual(observation.steps, ['navigate', 'manual']);
    assert.equal(observation.rows, 4);
    assert.equal(observation.released, true);
    assert.ok(observation.blockers.includes('missing-evidence'));
    assert.match(observation.screen, /^[a-f0-9]{64}$/);
  }
  assert.deepEqual(report.controls, ['none', 'blank', 'stale', 'duplicate', 'changed-build', 'offline-retry']);
}

async function bundle(root, contents) {
  const { build } = require(resolve(root, 'node_modules/esbuild'));
  const result = await build({ write: false, bundle: true, jsx: 'automatic', loader: { '.css': 'empty' },
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{"VITE_VERIFICATION_REHEARSAL":"1"}' },
    plugins: [{ name: 'private-transport', setup(api) {
      api.onResolve({ filter: /^webextension-polyfill$/ }, () => ({ path: 'tab', namespace: 'pilot' }));
      api.onLoad({ filter: /.*/, namespace: 'pilot' }, () => ({ contents: 'export default window.transport' }));
    } }],
    stdin: { resolveDir: root, loader: 'tsx', contents } });
  return result.outputFiles[0].text;
}

const webSource = `
  import { createRoot } from 'react-dom/client';
  import { ReviewBoard, ReviewActions } from './src/components/ReviewActions';
  const { item, userId } = window.seed;
  localStorage.setItem('arc_todo_token','local');
  createRoot(document.querySelector('main')).render(
    <ReviewBoard userId={userId}><article data-task-id={item.taskId} data-project-id={item.projectId}>
      <ReviewActions task={{id:item.taskId, projectId:item.projectId, status:'qa_test'}} revision={item.revision}/>
    </article></ReviewBoard>);
`;
const panelSource = `
  import { createRoot } from 'react-dom/client';
  import { attachCardLaunch, pendingCard } from './src/review-launch';
  import { ReviewQueue } from './src/sidepanel/ReviewInbox';
  if (location.origin === 'http://localhost:5173') attachCardLaunch();
  else {
    const deps = { sessionGet: window.transport.storage.session.get, fetch: async (url, init) => {
      if (!navigator.onLine) throw Error('Offline');
      return Response.json(await window.queue(init.body));
    }};
    async function launch(item, actor) {
      const { handoff, binding } = await window.prepare(item, actor);
      const doc = document.querySelector('iframe').contentDocument;
      return { ...handoff, decision: { binding, document:doc, screenId:'inbox', details:'', privateIdeas:true,
        current:h => h.token === handoff.token && doc === document.querySelector('iframe').contentDocument,
        expectedFact:'automatic', targetReached:() => doc.querySelector('details').open,
        respond:window.answer }};
    }
    window.render = async (userId, card) => {
      const request = card ? await pendingCard(userId, 1) : undefined;
      if (card && !request) throw Error('Missing card request');
      createRoot(document.querySelector('main')).render(<ReviewQueue userId={userId} deps={deps}
        launch={launch} request={request}/>);
    };
  }
`;

async function prepare(context, panel, start, observation) {
  const { db, setup, records, checkpoint } = context;
  const { port1, port2 } = new MessageChannel();
  let failure;
  port2.on('message', async cmd => {
    try {
      observation.steps.push(cmd.step.action);
      const frame = panel.frame({ name: 'app' });
      if (!cmd.stop) {
        assert.equal(cmd.step.action, 'navigate');
        assert.equal(cmd.step.target, inboxHref);
        await frame.goto(inboxHref);
        const rows = [...records.values()].map(r => ({ id: r.id, ...r.data }));
        await frame.evaluate(({ rows, tags }) => {
          Object.assign(document.documentElement.dataset, tags);
          for (const row of rows) {
            const li = document.createElement('li');
            li.dataset.id = row.id;
            li.dataset.read = String(row.isRead);
            li.textContent = row.from.name + ' · ' + row.minute + ' min · ' + (row.isRead ? 'Read' : 'Unread') + ' · ' + row.text;
            document.querySelector('ul').append(li);
          }
        }, { rows, tags: { runId: start.runId, build: checkpoint.build, persona: pin.persona,
          fixtureRevision: pin.fixtureRevision, screenId: 'inbox', stateRef: pin.expectedState } });
      }
      const result = await frame.evaluate(() => {
        const rows = [...document.querySelectorAll('li')].filter(el => el.checkVisibility());
        return { ...document.documentElement.dataset, href:location.href, visible:document.visibilityState === 'visible',
          owned:rows.map(el => el.dataset.id), facts:rows.length === 4 && new Set(rows.map(el => el.dataset.read)).size === 2
            ? ['inbox-list', 'mixed-read-states'] : ['empty'] };
      });
      observation.rows = result.owned.length;
      port2.postMessage({ ...result, id:cmd.id, tabId:'7' });
    } catch (error) { failure = error; port2.close(); }
  });
  try {
    const result = await prepareHandoff(db, setup, setup.environments, start, port1);
    if (failure) throw failure;
    assert.equal(result.ready, true, result.blocker);
    return result.handoff;
  } finally { port2.close(); }
}

async function exercise(browser, bundles, report, queue, context) {
  const { userId, list, act, row: { projectId, taskId } } = queue;
  const { db, setup, env, begin, records } = context;
  const snapshot = async () => ({
    classic: await queue.db.query('SELECT * FROM qa_queue_items ORDER BY id'),
    tasks: await queue.db.query('SELECT * FROM tasks ORDER BY id'),
    items: (await list()).items,
  });
  const before = await snapshot();
  const [item] = before.items;
  assert.equal(item.decisions.length, 2);
  const edit = text => queue.db.query('UPDATE tasks SET test_description=$1 WHERE id=$2', [text, taskId]);
  for (const [name, text] of [['none','[arc:human-review=none:v1]'], ['blank',''], ['stale','- Changed wording']]) {
    await edit(text);
    assert.equal((await list()).taskCount, 0, name);
    report.controls.push(name);
  }
  await edit(before.tasks[0].test_description);
  assert.deepEqual(await snapshot(), before);
  await db.query(`CREATE TABLE projects(id uuid, organization_id uuid, acronym text);
    CREATE TABLE project_members(project_id uuid, user_id uuid);
    CREATE TABLE project_products(project_id uuid, map_id text, revision int);
    CREATE TABLE product_ideas(project_id uuid, map_id text, owner_id uuid, id uuid PRIMARY KEY, draft jsonb,
      links jsonb DEFAULT '{}', created_at timestamptz DEFAULT now());`);
  await db.query("INSERT INTO projects VALUES ($1,$2,'demo')", [projectId,randomUUID()]);
  await db.query('INSERT INTO project_members VALUES ($1,$2)', [projectId,userId]);
  await db.query("INSERT INTO project_products VALUES ($1,'demo',1)", [projectId]);
  const ideas = new ProductIdeas(db, { reviewEpoch: async () => 1 });
  const sandbox = await browser.newContext({ serviceWorkers: 'block', offline: true });
  sandbox.setDefaultTimeout(4000);
  const unexpected = [];
  const failures = [];
  sandbox.on('weberror', event => failures.push(event.error()));
  await sandbox.route('**/*', route => {
    const url = route.request().url();
    const html = url === webUrl ? '<main></main>' :
      url === panelUrl ? '<main></main><iframe name="app" width="800" height="400"></iframe>' :
      url === inboxHref ? '<ul></ul><details><summary>Settings</summary><span data-fact="automatic">Automatic replies</span></details>' : '';
    if (!html) { unexpected.push(url); return route.abort(); }
    return route.fulfill({ contentType:'text/html', body:html });
  });
  const call = async body => {
    if (!body) return list();
    const { expectedVersion, action, ...input } = JSON.parse(body);
    assert.equal(input.taskId, taskId);
    return act({ version:expectedVersion }, input, action);
  };
  await sandbox.exposeFunction('queue', call);
  await sandbox.addInitScript(({ item, userId, webUrl }) => {
    window.seed = { item, userId };
    const tab = { id:1, windowId:1, active:true, url:webUrl };
    window.transport = {
      runtime: { onMessage:{ addListener:fn => window.receive = fn }, sendMessage:async () => { throw Error('Manual panel'); } },
      tabs: { query:async () => [tab], get:async () => tab, sendMessage:(_, msg) => window.forward(msg) },
      storage:{ session:{ get:async () => ({ 'arcTodo.token':'local','arcTodo.apiBase':'http://localhost:3000',
        'arcTodo.webOrigin':'http://localhost:5173' }) } },
    };
    window.fetch = async (url, init) => {
      if (!url.startsWith('http://localhost:3000/qa-runs/review-inbox')) throw Error('Unexpected request');
      return Response.json(await window.queue(init.body));
    };
  }, { item, userId, webUrl });
  try {
    const card = await sandbox.newPage();
    const click = (page, name) => page.getByRole('button', { name }).click();
    await card.goto(webUrl);
    await card.addScriptTag({ content: bundles.panel });
    await card.addScriptTag({ content: bundles.web });
    await click(card, /Queue/);
    await card.getByText('Queued', { exact:true }).waitFor();
    assert.equal((await list()).items[0].pinned, true);
    assert.deepEqual((await snapshot()).classic, before.classic);
    await click(card, /Review now/);
    await card.getByText('Open the extension to continue.').waitFor();
    assert.equal(card.url(), webUrl);
    assert.equal(records.size, 0);
    for (const [entry, actions] of [['card',['Aprovar','Aprovar']], ['queue',['Pular','Sugerir']], ['queue',['Rejeitar']]]) {
      const panel = await sandbox.newPage();
      const session = reviewContinuation(userId, [item], async actor => {
        assert.equal(actor, userId);
        return (await list()).items;
      }, setup);
      let respond;
      let index = 0;
      await panel.exposeFunction('forward', msg => card.evaluate(m => window.receive(m), msg));
      await panel.exposeFunction('prepare', async (selected, actor) => {
        try {
          assert.equal(actor, userId);
          assert.equal(records.size, 0);
          const live = await session.next(selected, selected.decisions[0].decisionId);
          const point = live.decisions[0];
          assert.equal(point.decisionId, item.decisions[index].decisionId);
          const mode = index++ ? 'interact' : 'observe';
          const start = await begin(mode, inboxHref, point);
          const observation = { entry, mode, steps: [] };
          const handoff = await prepare(context, panel, start, observation);
          const send = session.respond(selected, handoff, createReviewResponder(db, setup.environments, {
            projectId, userId, runId:start.runId, ideas, map:'demo',
            authorize:async () => ({ expiresAt:handoff.expiresAt }),
          }));
          respond = async (h, answer) => {
            assert.equal(answer.assisted, false);
            observation.screen = createHash('sha256').update(await panel.screenshot()).digest('hex');
            const receipt = await send(h, answer);
            assert.equal(receipt.cleanup.runId, h.runId);
            assert.equal(records.size, 0);
            if (!report.browser.length) {
              assert.deepEqual(await send(h, answer), receipt);
              report.controls.push('duplicate');
              const build = env.deployedBuild;
              env.deployedBuild = 'changed';
              try { await assert.rejects(send(h, answer)); } finally { env.deployedBuild = build; }
              report.controls.push('changed-build');
            }
            report.browser.push({ ...observation, disposition:receipt.disposition, released:receipt.cleanup.released,
              blockers:receipt.blockers });
            return receipt;
          };
          return { handoff, binding: { ...point, mode, hints:'hidden', answers:['confirmed','issue','change'],
            prompt:mode === 'observe' ? 'Which message needs attention first?' : 'Can you find automatic replies?' } };
        } catch (error) { failures.push(error); throw error; }
      });
      await panel.exposeFunction('answer', async (h, response) => {
        try { return await respond(h, response); } catch (error) { failures.push(error); throw error; }
      });
      await panel.goto(panelUrl);
      await panel.addScriptTag({ content:bundles.panel });
      if (entry === 'card') await sandbox.setOffline(false);
      await panel.evaluate(args => window.render(...args), [userId, entry === 'card']);
      if (entry === 'queue') {
        await panel.getByText(/Sem conexão/).waitFor();
        assert.equal(records.size, 0);
        await sandbox.setOffline(false);
        await panel.getByText('Inbox', { exact:true }).waitFor();
        if (!report.controls.includes('offline-retry')) report.controls.push('offline-retry');
        assert.equal(panel.frame({ name:'app' }).url(), 'about:blank');
        await click(panel, 'Iniciar fila');
      }
      for (const [i, action] of actions.entries()) {
        await panel.getByText(i ? /find automatic replies/ : /needs attention/).waitFor();
        if (i) {
          assert.ok(await panel.getByRole('button', { name:'Aprovar' }).isDisabled());
          await panel.frame({ name:'app' }).getByText('Settings').click();
        }
        await click(panel, action);
        if (['Sugerir','Rejeitar'].includes(action)) {
          await panel.locator('textarea').fill('Fictional inbox feedback');
          await click(panel, /Confirmar/);
        }
      }
      await panel.getByText('Decisões e pendências').waitFor();
      await click(panel, 'Finalizar');
      await panel.close();
      await sandbox.setOffline(true);
    }
    await click(card, /Queued/);
    await card.getByText('+ Queue', { exact:true }).waitFor();
    assert.equal(await db.manager.count(QaFinding), 1);
    assert.equal((await ideas.list(projectId,'demo',{ user:{ id:userId } })).length, 1);
    assert.deepEqual(await snapshot(), before);
    assert.deepEqual(unexpected, []);
    assert.deepEqual(failures, []);
  } catch (error) {
    throw failures[0] ?? error;
  } finally { await sandbox.close(); }
  report.restored = true;
}

async function pilot() {
  const extension = resolve(process.env.PILOT_EXTENSION || '../arc-todo-extension');
  const web = resolve(process.env.PILOT_WEB || '../arc-todo-web');
  const bundles = { panel: await bundle(extension, panelSource), web: await bundle(web, webSource) };
  const browser = await chromium.launch({ channel:process.env.PILOT_BROWSER || undefined,
    args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND'] });
  const report = { release:'HOLD', humanVerdict:null, engine:browser.version(), browser:[], controls:[], checks:[],
    clients:Object.fromEntries(Object.entries(bundles).map(([key, value]) => [key,createHash('sha256').update(value).digest('hex')])),
    automation:['Trusted card click and explicit panel open', 'Private fixture setup and navigation',
      'Queue start and offline retry', 'Settings discovery and all responses'],
    gaps:['Synthetic Inbox and extension transport', 'No live grants, installed panel, prior client or human discovery verdict'] };
  try {
    await board(queue => fixture(context => exercise(browser, bundles, report, queue, context),
      { projectId:queue.row.projectId, userId:queue.userId }));
  } finally { await browser.close(); }
  for (const name of ['review-inbox', 'review-inbox-fixture', 'review-preflight', 'verification-6-2']) {
    execFileSync(process.execPath, [resolve(__dirname, name + '.self-check.js')], { windowsHide:true });
    report.checks.push(name);
  }
  validate(report);
  return report;
}
module.exports = { pilot, validate };
