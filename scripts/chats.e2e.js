// Computer chats end to end with real programs (#arc-1437): this API (dist), a throwaway
// PostgreSQL, the relay binary and the agent binary, with a small bridge where the Windows
// service stands. The AI is the fake adapter of arc-windows. Nothing installed is touched.
//
//   ARC_E2E_RELAY=...\relay.exe ARC_E2E_AGENT=...\arc-windows-agent.exe \
//   ARC_E2E_FAKE_ACP=...\arc-windows\agent\src\chats\fake.mjs npm run test:chats-e2e
//
// Takes about 7 minutes: two of the drops last 60 seconds.
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { randomUUID: uuid, randomBytes } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what, ready, ms = 30_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) {
    const got = await ready();
    if (got) return got;
  }
  throw new Error(`never happened: ${what}`);
}

async function freePort() {
  const server = http.createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  server.close();
  await once(server, 'close');
  return port;
}

const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');

/** The Windows service between the relay and the agent, with its rules for frames. */
class Bridge {
  constructor(url, token, startAgent) {
    Object.assign(this, { url, token, startAgent });
    this.socket = null;
    this.held = false;
    this.closed = false;
    this.wait = 1000;
    this.enable = '{"SetEnable":{"on":false}}';
    this.status = 'disconnected';
    /** Every line the agent wrote, also the ones dropped. */
    this.said = [];
    this.spawnAgent();
    // The agent's own loop sends a heartbeat every 20 s; under --stdio only in answer to a
    // control frame. So the relay's last SetEnable is repeated, which changes nothing.
    this.beat = setInterval(() => this.tell(this.enable), 20_000);
    void this.connect();
  }

  spawnAgent() {
    this.agent = this.startAgent();
    let rest = '';
    this.agent.stdout.setEncoding('utf8').on('data', (text) => {
      const lines = (rest + text).split('\n');
      rest = lines.pop();
      for (const line of lines.filter(Boolean)) {
        this.said.push(line);
        // Dropped while disconnected, as the service drops them.
        if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(line);
      }
    });
    this.agent.stdin.on('error', () => {});
  }

  tell(line) {
    if (this.agent.exitCode === null) this.agent.stdin.write(`${line}\n`);
  }

  order(value) {
    this.tell(JSON.stringify(value));
  }

  relayState(status) {
    this.status = status;
    this.order({ RelayStatus: { status } });
  }

  async connect() {
    if (this.closed || this.held) return;
    const headers = { Authorization: `Bearer ${this.token}` };
    const socket = new WebSocket(this.url, { headers });
    this.socket = socket;
    let opened = false;
    socket.onopen = () => {
      opened = true;
      this.wait = 1000;
      this.relayState('connected');
    };
    socket.onmessage = ({ data }) => {
      for (const line of String(data).split('\n').filter((l) => l.trim())) {
        const kind = Object.keys(JSON.parse(line))[0] ?? JSON.parse(line);
        // The service keeps usage frames and drops what only this PC may send.
        if (['UsageScope', 'UsageAck', 'Chats', 'RelayStatus'].includes(kind)) continue;
        if (kind === 'SetEnable') this.enable = line;
        this.tell(line);
      }
    };
    socket.onerror = () => {};
    socket.onclose = async () => {
      if (this.socket !== socket) return;
      this.socket = null;
      if (this.closed) return;
      if (opened) this.relayState('disconnected');
      if (this.held) return;
      // Node's WebSocket does not show the status of a refused handshake.
      if (!opened && (await this.handshake()) === 401) return this.relayState('revoked');
      this.timer = setTimeout(() => void this.connect(), this.wait);
      this.wait = Math.min(this.wait * 2, 60_000);
    };
  }

  handshake() {
    return new Promise((resolve) => {
      const request = http.request(this.url.replace('ws:', 'http:'), {
        headers: {
          Authorization: `Bearer ${this.token}`,
          Connection: 'Upgrade',
          Upgrade: 'websocket',
          'Sec-WebSocket-Version': '13',
          'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
        },
      });
      request.on('upgrade', (_, socket) => (socket.destroy(), resolve(101)));
      request.on('response', (response) => (response.resume(), resolve(response.statusCode)));
      request.on('error', () => resolve(0));
      request.end();
    });
  }

  cut() {
    this.held = true;
    clearTimeout(this.timer);
    this.socket?.close();
  }

  async restore() {
    this.held = false;
    this.wait = 1000;
    await this.connect();
  }

  async restartAgent() {
    const old = this.agent;
    const gone = once(old, 'exit');
    old.kill();
    await gone;
    this.spawnAgent();
    // What the service replays to a new agent.
    this.relayState(this.status);
    this.tell(this.enable);
  }

  close() {
    this.closed = true;
    clearInterval(this.beat);
    clearTimeout(this.timer);
    this.socket?.close();
    this.agent.kill();
  }
}

/** One browser on the live stream. */
class Stream {
  static async open(url, headers) {
    const stream = new Stream();
    stream.messages = [];
    stream.gone = new AbortController();
    const response = await fetch(url, { headers, signal: stream.gone.signal });
    assert.equal(response.status, 200);
    stream.done = stream.read(response.body);
    return stream;
  }

  async read(body) {
    let rest = '';
    const decoder = new TextDecoder();
    try {
      for await (const chunk of body) {
        const blocks = (rest + decoder.decode(chunk, { stream: true })).split('\n\n');
        rest = blocks.pop();
        for (const block of blocks) {
          const fields = Object.fromEntries(block.split('\n').map((line) => line.split(/: (.*)/s, 2)));
          const data = fields.data && JSON.parse(fields.data);
          this.messages.push({ type: fields.event, id: fields.id, data, at: Date.now() });
        }
      }
    } catch {
      // Closed by this side, or by a restart of the API.
    }
    this.ended = true;
  }

  of(type) {
    return this.messages.filter((m) => m.type === type);
  }

  events() {
    return this.of('event').map((m) => m.data);
  }

  last() {
    return this.events().at(-1)?.seq ?? 0;
  }

  idle(after = 0) {
    return this.events().find((e) => e.seq > after && e.type === 'state' && e.state === 'idle');
  }

  close() {
    this.gone.abort();
  }
}

/** The whole local set. `adapters` are the two scripts the agent starts for Claude and Codex. */
async function startSet({ relayBin, agentBin, adapters, allowedFolder }, body) {
  const api = path.resolve(__dirname, '..');
  const { withCluster } = require('./pg-cluster');
  const { Client } = require('pg');
  const { JwtService } = require('@nestjs/jwt');
  const { mintMachineToken, hashMachineToken } = require('../dist/control/machine-token.util');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chats-e2e-'));
  const dir = (...parts) => {
    const full = path.join(root, ...parts);
    fs.mkdirSync(full, { recursive: true });
    return full;
  };
  const logs = { api: path.join(root, 'api.log'), relay: path.join(root, 'relay.log'), agent: path.join(root, 'agent.log') };
  const local = dir('local');
  const programData = dir('programdata');
  const fake = dir('fake');
  const notAllowed = dir('other');
  const repo = (folder) => {
    execFileSync('git', ['init', '-q', folder], { windowsHide: true });
    return folder;
  };
  const allowed = allowedFolder ?? repo(dir('shop'));
  repo(notAllowed);
  dir('local', 'ArcWindows');
  fs.writeFileSync(
    path.join(local, 'ArcWindows', 'goals.json'),
    JSON.stringify({ projects: { arc: { folder: allowed, allowed: true }, ide: { folder: notAllowed, allowed: false } } }),
  );
  // Object storage the API asks about at boot, and a guard: nothing leaves this PC.
  const storage = http.createServer((request, response) => {
    response.writeHead(200, { 'Content-Type': 'application/xml' });
    response.end(request.url.includes('location') ? '<LocationConstraint>us-east-1</LocationConstraint>' : '');
  });
  storage.listen(0, '127.0.0.1');
  await once(storage, 'listening');
  const guard = path.join(root, 'no-outside.js');
  fs.writeFileSync(
    guard,
    `const net = require('node:net');
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  let [first, host] = Array.isArray(args[0]) ? args[0] : args;
  if (typeof first === 'object') host = first.path ? 'localhost' : first.host;
  if (typeof host === 'string' && !['localhost', '127.0.0.1', '::1'].includes(host)) {
    process.stderr.write('OUTSIDE ' + host + '\\n');
    return this.destroy(new Error('outside'));
  }
  return connect.apply(this, args);
};
`,
  );

  // Nothing of this shell's own AI sessions or Arc settings reaches a program started here.
  const clean = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => k === 'CLAUDE_CODE_GIT_BASH_PATH' || !/^(CLAUDE|ANTHROPIC|CODEX_|ARC_|DB_)/i.test(k)),
  );
  const children = new Set();
  const run = (program, args, log, env, cwd = root) => {
    const child = spawn(program, args, { cwd, env: { ...clean, ...env }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const out = fs.createWriteStream(log, { flags: 'a' });
    child.stderr.on('data', (chunk) => out.write(chunk));
    if (log !== logs.agent) child.stdout.on('data', (chunk) => out.write(chunk));
    children.add(child);
    child.on('exit', () => children.delete(child));
    return child;
  };
  const stopChild = async (child) => {
    if (child.exitCode !== null || child.signalCode) return;
    const gone = once(child, 'exit');
    child.kill();
    await gone;
  };

  try {
    await withCluster(async (db) => {
      const secret = uuid();
      const internal = randomBytes(32).toString('hex');
      const apiPort = await freePort();
      const relayPort = await freePort();
      const apiUrl = `http://127.0.0.1:${apiPort}`;
      const relayUrl = `http://127.0.0.1:${relayPort}`;
      const set = { root, local, fake, allowed, logs, apiUrl, relayUrl, internal };

      set.startApi = async () => {
        set.api = run(process.execPath, ['--require', guard, path.join(api, 'dist', 'main.js')], logs.api, {
          NODE_ENV: 'test',
          PORT: String(apiPort),
          DB_HOST: db.host,
          DB_PORT: String(db.port),
          DB_USERNAME: db.username,
          DB_PASSWORD: db.password,
          DB_DATABASE: db.database,
          DB_MIGRATE_ON_START: 'true',
          JWT_SECRET: secret,
          ADMIN_USERNAME: 'e2e-admin',
          ADMIN_PASSWORD: uuid(),
          ARC_CONTROL_URL: relayUrl,
          ARC_CONTROL_INTERNAL_TOKEN: internal,
          ARC_SKIP_TASK_BOOT_SWEEP: '1',
          MINIO_ENDPOINT: '127.0.0.1',
          MINIO_PORT: String(storage.address().port),
        });
        await until('the API listens', async () => {
          assert.equal(set.api.exitCode, null, `the API ended:\n${read(logs.api).slice(-3000)}`);
          return fetch(`${apiUrl}/health`).then((r) => r.status < 500, () => false);
        }, 90_000);
      };
      set.startRelay = async () => {
        set.relay = run(relayBin, [], logs.relay, {
          ARC_TODO_API_URL: apiUrl,
          ARC_CONTROL_INTERNAL_TOKEN: internal,
          PORT: String(relayPort),
          RUST_LOG: 'debug',
        });
        await until('the relay listens', () => fetch(`${relayUrl}/health`).then((r) => r.ok, () => false));
      };
      set.stopApi = () => stopChild(set.api);
      set.stopRelay = () => stopChild(set.relay);

      await set.startApi();
      const pg = new Client({ host: db.host, port: db.port, user: db.username, password: db.password, database: db.database });
      await pg.connect();
      try {
        set.pg = pg;
        const user = async (name) =>
          (await pg.query('INSERT INTO users (username, password_hash) VALUES ($1, $2) RETURNING id', [name, 'x'])).rows[0].id;
        const admin = (await pg.query('SELECT id FROM users WHERE is_admin LIMIT 1')).rows[0].id;
        const jwt = new JwtService({ secret });
        const auth = (sub) => ({ Authorization: `Bearer ${jwt.sign({ sub, username: 'e2e' }, { expiresIn: '1h' })}` });
        set.ids = { owner: await user('owner'), stranger: await user('stranger'), admin };
        set.auth = Object.fromEntries(Object.entries(set.ids).map(([name, id]) => [name, auth(id)]));
        const token = mintMachineToken();
        set.machine = (
          await pg.query(
            `INSERT INTO machines (owner_user_id, kind, name, token_hash) VALUES ($1, 'windows', 'e2e PC', $2) RETURNING id`,
            [set.ids.owner, hashMachineToken(token)],
          )
        ).rows[0].id;
        await set.startRelay();

        set.bridge = new Bridge(`ws://127.0.0.1:${relayPort}/v1/machine/connect`, token, () =>
          run(agentBin, ['--stdio'], logs.agent, {
            LOCALAPPDATA: local,
            PROGRAMDATA: programData,
            FAKE_ACP_DIR: fake,
            ARC_WINDOWS_CLAUDE_ACP_JS: adapters.claude,
            ARC_WINDOWS_CODEX_ACP_JS: adapters.codex,
          }),
        );

        set.call = async (method, route, body, who = 'owner', headers = { Origin: process.env.CORS_ORIGIN ?? 'http://localhost:5173' }) => {
          const response = await fetch(`${apiUrl}${route}`, {
            method,
            headers: { ...(who ? set.auth[who] : {}), 'Content-Type': 'application/json', ...headers },
            body: body && JSON.stringify(body),
          });
          return { status: response.status, body: await response.json() };
        };
        set.chats = `/machines/${set.machine}/chats`;
        set.ok = async (method, route, body) => {
          const got = await set.call(method, route, body);
          assert.ok(got.status < 300, `${method} ${route.slice(-40)} answered ${got.status} ${got.body.code}`);
          return got.body;
        };
        set.open = async (ai, project = 'arc') => {
          const chatId = uuid();
          await set.ok('POST', set.chats, { chatId, project, ai });
          return chatId;
        };
        set.send = (chatId, text, messageId = uuid()) => set.ok('POST', `${set.chats}/${chatId}/messages`, { messageId, text });
        set.stream = (chatId, after = 0, headers = {}) =>
          Stream.open(`${apiUrl}${set.chats}/stream?chat=${chatId}&after=${after}`, { ...set.auth.owner, ...headers });
        set.events = async (chatId) => {
          const all = [];
          for (let more = true; more; ) {
            const page = await set.ok('GET', `${set.chats}/${chatId}/events?after=${all.at(-1)?.seq ?? 0}`);
            all.push(...page.events);
            more = page.more;
          }
          return all;
        };
        set.chat = async (chatId) => (await set.ok('GET', set.chats)).chats.find((c) => c.id === chatId);
        /** The event log on the PC itself. */
        set.pcLog = (chatId) =>
          read(path.join(local, 'ArcWindows', 'chats', `${chatId}.ndjson`)).split('\n').filter(Boolean).map((l) => JSON.parse(l));
        set.online = () =>
          until('the PC is there', async () => (await set.call('GET', set.chats)).status === 200, 90_000);

        set.bridge.order({ Chats: { order: { Switch: { on: true } } } });
        await set.online();
        await body(set);
      } finally {
        set.bridge?.close();
        await pg.end();
      }
    });
  } finally {
    await Promise.all([...children].map(stopChild));
    storage.close();
    // Windows can hold a program file for a moment after its process ended.
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
  }
}

module.exports = { startSet, Stream, sleep, until, read, uuid, main };

// ------------------------------------------------------------------------------- proofs

const answer = (events) => events.filter((e) => e.type === 'text').map((e) => e.text).join('');
const pieces = (n) => Array.from({ length: n }, (_, i) => `p${i + 1} `).join('');
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/**
 * Nothing missing and nothing doubled: numbers only rise, every other event keeps its own,
 * and a joined piece stands exactly for the numbers it skips.
 */
function whole(got, log, count) {
  let before = 0;
  for (const event of got) {
    assert.ok(event.seq > before, `number ${event.seq} after ${before}`);
    const skipped = log.filter((e) => e.seq > before && e.seq <= event.seq);
    if (event.type === 'text') {
      assert.ok(skipped.every((e) => e.type === 'text'), `a text hides other events before ${event.seq}`);
      assert.equal(event.text, answer(skipped), `the text up to ${event.seq}`);
    } else {
      assert.equal(event.seq, before + 1, `a hole before ${event.seq}`);
    }
    before = event.seq;
  }
  assert.equal(before, log.at(-1).seq, 'the last number');
  if (count) assert.equal(answer(got), pieces(count), 'the joined answer');
}

async function proofs(set) {
  const { bridge, call, ok, open, send, stream, fake, chats } = set;
  const fakeLines = (kind) => read(path.join(fake, 'log.txt')).split('\n').filter((l) => l.startsWith(`${kind} `)).length;
  const started = () => `${fakeLines('new')} new, ${fakeLines('prompt')} prompt`;
  const check = async (name, fn) => {
    const from = Date.now();
    const seen = await fn();
    console.log(`ok ${name} [${((Date.now() - from) / 1000).toFixed(1)} s]\n   ${seen}`);
  };
  const state = async (chatId) => (await set.chat(chatId)).state;
  const refused = async (want, method, route, body, who) => {
    const got = await call(method, route, body, who);
    assert.equal(got.body.code ? `${got.status} ${got.body.code}` : got.status, want, `${method} ${route.slice(-30)}`);
  };
  const { APP_ERRORS } = require('../dist/errors/app-errors');
  const error = (key) => `${APP_ERRORS[key].status} ${APP_ERRORS[key].code}`;

  await check('1 a chat with each AI, pieces over time, ends idle', async () => {
    const seen = [];
    for (const ai of ['claude', 'codex']) {
      const chat = await open(ai);
      const browser = await stream(chat);
      await send(chat, 'pieces:10 delay:200');
      await until('idle', () => browser.idle());
      const at = browser.of('event').filter((m) => m.data.type === 'text').map((m) => m.at);
      const spread = at.at(-1) - at[0];
      assert.equal(answer(browser.events()), pieces(10));
      assert.ok(at.length === 10 && spread > 1200, `${at.length} pieces over ${spread} ms`);
      whole(browser.events(), set.pcLog(chat), 10);
      assert.equal(await state(chat), 'idle');
      browser.close();
      seen.push(`${ai}: ${at.length} pieces over ${spread} ms, then idle`);
    }
    return seen.join('; ');
  });

  await check('2a the PC drops for 60 s in a long answer, the browser stays', async () => {
    const chat = await open('claude');
    const browser = await stream(chat);
    await send(chat, 'pieces:170 delay:500');
    await sleep(8000);
    const before = browser.events().length;
    bridge.cut();
    await sleep(60_000);
    assert.ok(browser.of('pc').some((m) => m.data.online === false), 'offline was not said');
    const during = set.pcLog(chat).length;
    await bridge.restore();
    await until('idle', () => browser.idle(), 60_000);
    whole(browser.events(), set.pcLog(chat), 170);
    browser.close();
    return `${before} events before the drop, PC log had ${during} at its end, stream said offline, ${set.pcLog(chat).length} numbers complete and not doubled`;
  });

  await check('2b the same with the browser gone too, back with Last-Event-ID', async () => {
    const chat = await open('claude');
    const first = await stream(chat);
    await send(chat, 'pieces:80 delay:300');
    await sleep(6000);
    bridge.cut();
    await until('offline said', () => first.of('pc').some((m) => m.data.online === false));
    first.close();
    await first.done;
    const last = first.last();
    await sleep(30_000);
    const second = await stream(chat, 0, { 'Last-Event-ID': String(last) });
    await until('offline on the new stream', () => second.of('pc')[0]);
    assert.equal(second.of('pc')[0].data.online, false);
    await sleep(30_000);
    assert.equal(second.events().length, 0, 'events with the PC away');
    const done = set.pcLog(chat).at(-1);
    assert.ok(done.type === 'state' && done.state === 'idle', 'the answer ended on the PC while it was away');
    await bridge.restore();
    await until('idle', () => second.idle(last), 60_000);
    assert.ok(second.events()[0].seq > last, 'an event came twice');
    whole([...first.events(), ...second.events()], set.pcLog(chat), 80);
    second.close();
    return `left at number ${last}, the answer ended while offline, the new stream brought ${last + 1}..${done.seq} once`;
  });

  await check('2c the relay restarts and then the API, in a running answer', async () => {
    const chat = await open('codex');
    const first = await stream(chat);
    await send(chat, 'pieces:90 delay:300');
    await sleep(4000);
    await set.stopRelay();
    await until('offline said', () => first.of('pc').some((m) => m.data.online === false));
    await sleep(3000);
    await set.startRelay();
    await until('online again', () => first.of('pc').at(-1).data.chats === true);
    await sleep(2000);
    await set.stopApi();
    await first.done;
    await set.startApi();
    const second = await stream(chat, 0, { 'Last-Event-ID': String(first.last()) });
    await until('idle', () => second.idle(first.last()), 60_000);
    whole([...first.events(), ...second.events()], set.pcLog(chat), 90);
    second.close();
    return `first stream up to ${first.last() && first.events().at(-1).seq}, second to ${second.last()}, nothing missing or doubled`;
  });

  await check('3 stop, pause and switch off end the answer and its child process', async () => {
    const seen = [];
    const ways = [
      ['stop', (chat) => ok('POST', `${chats}/${chat}/stop`), null],
      ['pause', () => bridge.order({ SetPause: { on: true } }), () => bridge.order({ SetPause: { on: false } })],
      ['switch off', () => bridge.order({ Chats: { order: { Switch: { on: false } } } }),
        () => bridge.order({ Chats: { order: { Switch: { on: true } } } })],
    ];
    for (const [name, end, undo] of ways) {
      const chat = await open('claude');
      fs.rmSync(path.join(fake, 'child.txt'), { force: true });
      await send(chat, 'pieces:3 delay:100 child hang');
      await until('the answer runs', () => answer(set.pcLog(chat)) === pieces(3));
      const child = Number(read(path.join(fake, 'child.txt')));
      assert.ok(alive(child), 'the child was never there');
      const from = Date.now();
      await end(chat);
      await until('the child ends', () => !alive(child), 10_000);
      const ms = Date.now() - from;
      const stopped = set.pcLog(chat).at(-1);
      assert.equal(stopped.state, 'stopped');
      undo?.();
      await until('back', async () => (await call('GET', chats)).status === 200);
      assert.equal(await state(chat), 'stopped');
      seen.push(`${name}: child gone after ${ms} ms, "${stopped.reason}"`);
    }
    return seen.join('; ');
  });

  await check('4 refused, and nothing starts on the PC', async () => {
    const chat = await open('claude');
    await send(chat, 'pieces:1');
    await until('idle', async () => (await state(chat)) === 'idle');
    const before = started();
    const routes = (id) => [
      ['GET', chats],
      ['POST', chats, { chatId: uuid(), project: 'arc', ai: 'claude' }],
      ['POST', `${chats}/${id}/messages`, { messageId: uuid(), text: 'no' }],
      ['POST', `${chats}/${id}/stop`],
      ['GET', `${chats}/${id}/events?after=0`],
      ['GET', `${chats}/stream?chat=${id}`],
    ];
    for (const [method, route, body] of routes(chat)) {
      await refused(error('CONTROL_NOT_FOUND'), method, route, body, 'stranger');
      await refused(error('CONTROL_NOT_FOUND'), method, route, body, 'admin');
      assert.equal((await call(method, route, body, null)).status, 401);
    }
    for (const project of ['ide', 'zzz']) {
      await refused(error('CHAT_REFUSED_PROJECT_NOT_ALLOWED'), 'POST', chats, { chatId: uuid(), project, ai: 'claude' });
    }
    const folder = { chatId: uuid(), project: 'arc', ai: 'claude', folder: 'C:\\' };
    assert.equal((await call('POST', chats, folder)).status, 400);
    const relay = (bearer, userId) =>
      fetch(`${set.relayUrl}/internal/machines/chat`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ machineId: set.machine, userId, request: { op: 'send', chatId: chat, messageId: uuid(), text: 'no' } }),
      });
    assert.equal((await relay('wrong', set.ids.owner)).status, 401);
    assert.deepEqual(await (await relay(set.internal, set.ids.stranger)).json(), { delivered: false, reason: 'not_owner' });
    const other = await fetch(
      `${set.relayUrl}/internal/machines/chat-events?machineId=${set.machine}&userId=${set.ids.stranger}`,
      { headers: { Authorization: `Bearer ${set.internal}` }, signal: AbortSignal.timeout(1500) },
    );
    const reader = other.body.getReader();
    const line = new TextDecoder().decode((await reader.read()).value).trim();
    assert.deepEqual(JSON.parse(line), { type: 'pc', online: false, chats: null });
    await reader.cancel();
    bridge.order({ Chats: { order: { Switch: { on: false } } } });
    await until('the relay knows', async () => (await call('GET', chats)).body.code === APP_ERRORS.CHATS_OFF.code);
    for (const [method, route, body] of routes(chat).slice(0, 5)) await refused(error('CHATS_OFF'), method, route, body);
    bridge.order({ Chats: { order: { Switch: { on: true } } } });
    await set.online();
    await sleep(1000);
    assert.equal(started(), before);
    return `stranger and administrator 404 on 6 routes, no token 401, project not allowed and unknown 409, folder in the body 400, relay 401 / not_owner / offline only, switch off 403; fake log unchanged at ${before}`;
  });

  await check('5 one prompt for one message id; nothing runs late', async () => {
    const chat = await open('claude');
    const id = uuid();
    const from = fakeLines('prompt');
    const both = await Promise.all([send(chat, 'pieces:2', id), send(chat, 'pieces:2', id)]);
    assert.deepEqual(both.map((b) => b.duplicate).sort(), [false, true]);
    await until('idle', async () => (await state(chat)) === 'idle');
    await bridge.restartAgent();
    await set.online();
    const again = await send(chat, 'pieces:2', id);
    assert.deepEqual([again.duplicate, again.seq, fakeLines('prompt') - from], [true, both[0].seq, 1]);
    bridge.cut();
    await until('the relay knows', async () => (await call('GET', chats)).status === 503);
    const at = Date.now();
    await refused(error('CHAT_PC_OFFLINE'), 'POST', `${chats}/${chat}/messages`, { messageId: uuid(), text: 'late' });
    const ms = Date.now() - at;
    await bridge.restore();
    await set.online();
    await sleep(15_000);
    assert.equal(fakeLines('prompt') - from, 1);
    const old = uuid();
    const request = { op: 'send', chatId: chat, messageId: uuid(), text: 'old' };
    bridge.order({ Chat: { id: old, sent_at: Date.now() - 61_000, request } });
    const reply = await until('the reply', () => bridge.said.find((l) => l.includes(old)));
    assert.equal(JSON.parse(reply).ChatReply.payload.code, 'too_old');
    assert.equal(fakeLines('prompt') - from, 1);
    return `twice at once and after an agent restart: 1 prompt; offline send failed in ${ms} ms and nothing ran in 15 s after; a 61 s old frame: too_old`;
  });

  const word = `Quokka${randomBytes(6).toString('hex')}`;
  await check('6 the words stay on the PC', async () => {
    fs.writeFileSync(path.join(set.allowed, `${word}.txt`), 'x');
    const chat = await open('claude');
    const browser = await stream(chat);
    const prompt = `echo read:${word}.txt ${word} pieces:400 delay:1`;
    await send(chat, prompt);
    await until('idle', () => browser.idle(), 60_000);
    assert.ok(answer(browser.events()).includes(word), 'the answer has the word');
    assert.ok(browser.events().some((e) => e.type === 'step' && e.title.includes(word)), 'a step names the file');
    const got = browser.events();
    browser.close();
    const tables = (await set.pg.query(`SELECT schemaname s, tablename t FROM pg_tables WHERE schemaname NOT IN ('pg_catalog','information_schema')`)).rows;
    let rows = 0;
    for (const { s, t } of tables) {
      const found = (await set.pg.query(`SELECT count(*)::int n, count(*) FILTER (WHERE x::text ILIKE $1)::int hit FROM "${s}"."${t}" x`, [`%${word}%`])).rows[0];
      rows += found.n;
      assert.equal(found.hit, 0, `the word is in table ${t}`);
    }
    const { rows: [{ d }] } = await set.pg.query(`SELECT current_setting('data_directory') d`);
    const searched = { 'API log': set.logs.api, 'relay log': set.logs.relay, 'agent stderr': set.logs.agent, 'database log': path.join(d, '..', 'log') };
    for (const [name, file] of Object.entries(searched)) {
      assert.ok(fs.existsSync(file), `no ${name} to search`);
      assert.ok(!read(file).includes(word), `the word is in the ${name}`);
    }
    assert.ok(/DEBUG/.test(read(set.logs.relay)), 'the relay logged at debug level');
    assert.ok(!read(set.logs.api).includes('OUTSIDE '), 'the API tried to reach outside');
    const onPc = set.pcLog(chat).filter((e) => JSON.stringify(e).includes(word)).length;
    assert.ok(onPc > 0, 'the search does not find it where it is');
    await bridge.restartAgent();
    await set.online();
    const again = await set.events(chat);
    assert.equal(answer(again), answer(got));
    assert.equal(again.find((e) => e.type === 'message').text, prompt);
    whole(again, set.pcLog(chat));
    return `not in ${tables.length} tables (${rows} rows), API, relay (debug), database and agent stderr logs; in ${onPc} events of the PC's log; after an agent restart the API reads all ${again.at(-1).seq} numbers`;
  });

  await check('7 with the PC away nothing is cached', async () => {
    const [{ id }] = (await ok('GET', chats)).chats;
    bridge.cut();
    await until('the relay knows', async () => (await call('GET', chats)).status === 503);
    await refused(error('CHAT_PC_OFFLINE'), 'GET', chats);
    await refused(error('CHAT_PC_OFFLINE'), 'GET', `${chats}/${id}/events?after=0`);
    await bridge.restore();
    await set.online();
    return `list and events answer ${error('CHAT_PC_OFFLINE')}`;
  });

  await check('4 revoked PC, in the middle of an answer', async () => {
    const chat = await open('claude');
    const browser = await stream(chat);
    fs.rmSync(path.join(fake, 'child.txt'), { force: true });
    await send(chat, 'pieces:300 delay:500 child');
    await sleep(3000);
    const child = Number(read(path.join(fake, 'child.txt')));
    assert.ok(alive(child));
    const from = Date.now();
    await ok('POST', `/machines/${set.machine}/revoke`);
    await refused(error('CONTROL_REVOKED'), 'GET', chats);
    await until('the stream ends', () => browser.ended, 30_000);
    const streamMs = Date.now() - from;
    await until('the answer ends', () => set.pcLog(chat).at(-1).state === 'stopped', 60_000);
    const stopped = set.pcLog(chat).at(-1);
    await until('the child ends', () => !alive(child), 10_000);
    const before = started();
    await refused(error('CONTROL_REVOKED'), 'POST', `${chats}/${chat}/messages`, { messageId: uuid(), text: 'no' });
    await refused(error('CONTROL_REVOKED'), 'POST', chats, { chatId: uuid(), project: 'arc', ai: 'claude' });
    await sleep(2000);
    assert.equal(started(), before);
    return `403 at once, browser stream ended after ${streamMs} ms, answer ended on the PC after ${stopped.at - from} ms ("${stopped.reason}"), nothing started after`;
  });
}

/** Runs `body` on the real programs named in the environment. */
function main(body) {
  const names = { relayBin: 'ARC_E2E_RELAY', agentBin: 'ARC_E2E_AGENT', fakeJs: 'ARC_E2E_FAKE_ACP' };
  const paths = Object.fromEntries(Object.entries(names).map(([key, name]) => [key, process.env[name]]));
  const missing = Object.entries(names).filter(([key]) => !paths[key] || !fs.existsSync(paths[key])).map(([, name]) => name);
  if (missing.length) {
    console.error(`chats e2e: set ${missing.join(', ')} to the built relay, the built agent and agent/src/chats/fake.mjs of arc-windows.`);
    process.exit(2);
  }
  const fakeJs = path.resolve(paths.fakeJs);
  startSet({ ...paths, adapters: { claude: fakeJs, codex: fakeJs } }, body).then(
    () => console.log('chats e2e: all proofs passed'),
    (error) => {
      console.error(error);
      process.exitCode = 1;
    },
  );
}

if (require.main === module) main(proofs);
