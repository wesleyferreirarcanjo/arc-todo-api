/**
 * Computer chats in the API (#arc-1428): the real controller, validation and exception filter
 * against a small fake relay on a local port. No database. Run: `npm run test:chats`.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { AddressInfo } from 'node:net';
import { Module, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_FILTER, NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { getRepositoryToken } from '@nestjs/typeorm';
import { AppExceptionFilter } from '../errors/app-exception.filter';
import { APP_ERRORS, appError } from '../errors/app-errors';
import { ChatResume } from './chats.resume';
import { ChatsController } from './chats.controller';
import { ChatsService, ndjsonLines } from './chats.service';
import { Machine } from './machine.entity';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const passport = require('passport');

const TOKEN = 'relay-token';
const OWNER = randomUUID();
const STRANGER = randomUUID();
const ADMIN = randomUUID();
const MACHINE = randomUUID();
const CHAT = randomUUID();
/** Must never show up in anything the API prints. */
const WORD = 'Zyzzyva93';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what: string, ready: () => boolean): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (ready()) return;
    await sleep(10);
  }
  assert.fail(`never happened: ${what}`);
}

type Ev = { seq: number; type: string; text?: string };

/** The relay and the PC behind it. */
class FakeRelay {
  server!: Server;
  port = 0;
  /** What the PC answers with instead of doing the work. */
  fault: null | 'offline' | 'unsupported' | 'not_owner' | 'silent' | 'hang' | 'broken' | { code: string } = null;
  asked: Record<string, unknown>[] = [];
  readers = new Set<ServerResponse>();
  events: Ev[] = [];
  messages = new Map<string, number>();
  pageSize = 3;
  pc = { online: true, chats: true as boolean | null };

  async start(): Promise<void> {
    this.server = createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((resolve) => this.server.listen(this.port, '127.0.0.1', resolve));
    this.port = (this.server.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise((resolve) => this.server.close(resolve));
    this.readers.clear();
  }

  /** An event on the PC that nobody is told about. */
  add(text = 'x'): Ev {
    const event = { seq: this.events.length + 1, type: 'text', text };
    this.events.push(event);
    return event;
  }

  push(line: unknown): void {
    for (const reader of this.readers) reader.write(`${JSON.stringify(line)}\n`);
  }

  say(text = 'x'): void {
    this.push({ type: 'event', chatId: CHAT, event: this.add(text) });
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return void res.writeHead(401).end();
    const url = new URL(req.url!, 'http://relay');
    if (url.pathname === '/internal/machines/chat-events') {
      assert.equal(url.searchParams.get('machineId'), MACHINE);
      assert.equal(url.searchParams.get('userId'), OWNER);
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      this.readers.add(res);
      res.on('close', () => this.readers.delete(res));
      res.write(`${JSON.stringify({ type: 'pc', ...this.pc })}\n\n`);
      return;
    }
    let text = '';
    for await (const chunk of req) text += chunk;
    const { machineId, userId, request } = JSON.parse(text);
    assert.deepEqual([machineId, userId], [MACHINE, OWNER]);
    this.asked.push(request);
    const answer = (body: unknown) => res.end(JSON.stringify(body));
    const fault = this.fault;
    if (fault === 'hang') return;
    if (fault === 'broken') return void res.end(`{"delivered":true,"payload":${WORD}`);
    if (fault === 'silent') return void answer({ delivered: true, answered: false });
    if (typeof fault === 'string') return void answer({ delivered: false, reason: fault });
    if (fault) {
      return void answer({ delivered: true, answered: true, ok: false, payload: { code: fault.code, reason: WORD } });
    }
    answer({ delivered: true, answered: true, ok: true, payload: this.work(request) });
  }

  private work(request: { op: string; messageId?: string; after?: number }): unknown {
    if (request.op === 'send') {
      const known = this.messages.get(request.messageId!);
      if (known) return { seq: known, duplicate: true };
      const seq = this.add(WORD).seq;
      this.messages.set(request.messageId!, seq);
      return { seq, duplicate: false };
    }
    if (request.op === 'events') {
      const rest = this.events.filter((event) => event.seq > request.after!);
      return { events: rest.slice(0, this.pageSize), more: rest.length > this.pageSize, lastSeq: this.events.length };
    }
    if (request.op === 'list') return { projects: ['arc'], ais: ['claude'], chats: [] };
    return { chat: { id: CHAT, name: WORD } };
  }
}

type Message = { type: string; id?: string; data: any };

/** One browser on the stream. */
class Reader {
  messages: Message[] = [];
  ended = false;
  private readonly gone = new AbortController();
  response!: Response;

  static async open(url: string, headers: Record<string, string> = {}): Promise<Reader> {
    const reader = new Reader();
    reader.response = await fetch(url, { headers: { 'x-user': OWNER, ...headers }, signal: reader.gone.signal });
    if (reader.response.ok) void reader.read();
    return reader;
  }

  private async read(): Promise<void> {
    let rest = '';
    const decoder = new TextDecoder();
    try {
      for await (const chunk of this.response.body as unknown as AsyncIterable<Uint8Array>) {
        const blocks = (rest + decoder.decode(chunk, { stream: true })).split('\n\n');
        rest = blocks.pop()!;
        for (const block of blocks) {
          const fields = Object.fromEntries(block.split('\n').map((line) => line.split(/: (.*)/s, 2)));
          this.messages.push({ type: fields.event, id: fields.id, data: fields.data && JSON.parse(fields.data) });
        }
      }
    } catch {
      // Closed by this side.
    }
    this.ended = true;
  }

  of(type: string): Message[] {
    return this.messages.filter((message) => message.type === type);
  }

  seqs(): number[] {
    return this.of('event').map((message) => message.data.seq);
  }

  leave(): void {
    this.gone.abort();
  }
}

const upTo = (n: number, from = 1) => Array.from({ length: n - from + 1 }, (_, i) => from + i);

/** The small class on its own: what the HTTP side cannot time exactly. */
async function checkResume(): Promise<void> {
  const store = upTo(12).map((seq) => ({ seq }));
  const seen: number[] = [];
  let fails = 1;
  const reads: number[] = [];
  const resume = new ChatResume({
    after: 2,
    retryMs: 20,
    maxWaiting: 3,
    readPage: async (after) => {
      reads.push(after);
      if (fails-- > 0) throw new Error('offline');
      await sleep(5);
      const events = store.filter((event) => event.seq > after).slice(0, 4);
      return { events, more: after + 4 < 12, lastSeq: 12 };
    },
    emit: (event) => void seen.push(event.seq),
  });
  resume.catchUp();
  // While the read fails and then runs, more live events come than may wait.
  for (const event of store.slice(5)) resume.live(event);
  await until('resume', () => seen.length === 10);
  await sleep(30);
  assert.deepEqual(seen, upTo(12, 3));
  assert.equal(reads.filter((after) => after === 2).length, 2, 'one retry, not one per live event');

  // A hole that the PC cannot fill does not stop the stream or loop.
  resume.live({ seq: 20 });
  await until('hole', () => seen.at(-1) === 20);
  resume.close();
  resume.live({ seq: 21 });
  assert.equal(seen.at(-1), 20);

  async function* bytes() {
    // "é€" cut in the middle of both characters and of the line.
    const all = Buffer.from('{"a":"é€"}\n\n{"b":1}\n{"cu');
    for (let i = 0; i < all.length; i += 1) yield all.subarray(i, i + 1);
  }
  const lines: string[] = [];
  for await (const line of ndjsonLines(bytes())) lines.push(line);
  assert.deepEqual(lines, ['{"a":"é€"}', '', '{"b":1}']);
}

async function main(): Promise<void> {
  const printed: string[] = [];
  const outputs = [process.stdout, process.stderr].map((stream) => {
    const write = stream.write.bind(stream);
    stream.write = ((chunk: unknown, ...rest: unknown[]) => {
      printed.push(String(chunk));
      return (write as (...args: unknown[]) => boolean)(chunk, ...rest);
    }) as typeof stream.write;
    return () => (stream.write = write);
  });

  await checkResume();

  const relay = new FakeRelay();
  await relay.start();
  const env: Record<string, string | undefined> = {
    ARC_CONTROL_URL: `http://127.0.0.1:${relay.port}/`,
    ARC_CONTROL_INTERNAL_TOKEN: TOKEN,
  };
  const machine = { id: MACHINE, ownerUserId: OWNER, kind: 'windows', revokedAt: null as Date | null };
  // Only `findOne`: any write would throw.
  const machines = {
    findOne: async ({ where }: { where: { id: string } }) => (where.id === MACHINE ? { ...machine } : null),
  };

  passport.use('jwt', {
    authenticate(this: any, req: IncomingMessage) {
      const id = req.headers['x-user'];
      if (id) this.success({ id });
      else this.fail(401);
    },
  });

  @Module({
    controllers: [ChatsController],
    providers: [
      ChatsService,
      { provide: ConfigService, useValue: { get: (key: string) => env[key] } },
      { provide: getRepositoryToken(Machine), useValue: machines },
      { provide: APP_FILTER, useClass: AppExceptionFilter },
    ],
  })
  class CheckModule {}

  // As in main.ts.
  const app = await NestFactory.create<NestExpressApplication>(CheckModule, { bodyParser: false });
  app.useBodyParser('json', { limit: '2mb' });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      exceptionFactory: () => appError('VAL_REQUEST'),
    }),
  );
  await app.listen(0, '127.0.0.1');
  Object.assign(app.get(ChatsService).timing, {
    callMs: 300,
    heartbeatMs: 200,
    recheckMs: 100,
    backoffMs: 30,
    maxBackoffMs: 100,
    retryReadMs: 50,
  });
  const base = `${await app.getUrl()}/machines`;
  const chats = `${base}/${MACHINE}/chats`;

  /** As the web app sends it; an answer and a mode need it. */
  const ORIGIN = 'http://localhost:5173';
  const call = async (
    method: string,
    url: string,
    body?: unknown,
    user: string = OWNER,
    extra: Record<string, string> = { origin: ORIGIN },
  ) => {
    const response = await fetch(url, {
      method,
      headers: { 'x-user': user, 'Content-Type': 'application/json', ...extra },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as any };
  };
  const refused = async (key: keyof typeof APP_ERRORS, method: string, url: string, body?: unknown, user?: string) => {
    const got = await call(method, url, body, user);
    const want = APP_ERRORS[key];
    assert.deepEqual(got.body, { statusCode: want.status, code: want.code, message: want.message }, `${key} ${url}`);
    assert.equal(got.status, want.status);
  };

  const open = { chatId: CHAT, project: 'arc', ai: 'claude' };
  const message = { messageId: randomUUID(), text: WORD };
  const answer = { requestId: randomUUID(), optionId: 'allow' };
  const routes: [string, string, unknown?][] = [
    ['GET', chats],
    ['POST', chats, open],
    ['POST', `${chats}/${CHAT}/messages`, message],
    ['POST', `${chats}/${CHAT}/stop`],
    ['GET', `${chats}/${CHAT}/events?after=0`],
    ['GET', `${chats}/stream?chat=${CHAT}`],
    ['POST', `${chats}/${CHAT}/answer`, answer],
    ['POST', `${chats}/${CHAT}/mode`, { mode: 'full' }],
  ];

  // Stranger, administrator, unknown PC, revoked PC: nothing reaches the relay.
  for (const [method, url, body] of routes) {
    await refused('CONTROL_NOT_FOUND', method, url, body, STRANGER);
    await refused('CONTROL_NOT_FOUND', method, url, body, ADMIN);
    await refused('CONTROL_NOT_FOUND', method, url.replace(MACHINE, randomUUID()), body);
    assert.equal((await call(method, url, body, '')).status, 401);
    machine.revokedAt = new Date();
    await refused('CONTROL_REVOKED', method, url, body);
    await refused('CONTROL_NOT_FOUND', method, url, body, ADMIN);
    machine.revokedAt = null;
  }
  assert.equal(relay.asked.length, 0);
  assert.equal(relay.readers.size, 0);

  // The routes send exactly the agreed requests.
  for (const [method, url, body] of routes.slice(0, 5)) {
    assert.ok((await call(method, url, body)).status < 300, url);
  }
  assert.deepEqual(relay.asked, [
    { op: 'list' },
    { op: 'open', ...open },
    { op: 'send', chatId: CHAT, ...message },
    { op: 'stop', chatId: CHAT },
    { op: 'events', chatId: CHAT, after: 0 },
  ]);
  // Without a project the PC is not told one.
  const withoutProject = { chatId: CHAT, ai: 'claude' };
  assert.equal((await call('POST', chats, withoutProject)).status, 201);
  assert.deepEqual(relay.asked.at(-1), { op: 'open', ...withoutProject });
  // An answer and a mode reach the PC as agreed, from a person only.
  assert.equal((await call('POST', `${chats}/${CHAT}/answer`, answer)).status, 201);
  assert.deepEqual(relay.asked.at(-1), { op: 'answer', chatId: CHAT, ...answer });
  for (const mode of ['full', 'normal']) {
    assert.equal((await call('POST', `${chats}/${CHAT}/mode`, { mode })).status, 201);
    assert.deepEqual(relay.asked.at(-1), { op: 'mode', chatId: CHAT, mode });
  }
  const askedByPerson = relay.asked.length;
  const notPersons: Record<string, string>[] = [
    {},
    { origin: ORIGIN, 'x-arc-source': 'mcp' },
    { origin: 'https://evil.example' },
  ];
  for (const [method, url, body] of routes.slice(6)) {
    for (const headers of notPersons) {
      const got = await call(method, url, body, OWNER, headers);
      assert.deepEqual([got.status, got.body.code], [403, APP_ERRORS.NEED_PERSON_ONLY.code], url);
    }
  }
  assert.equal(relay.asked.length, askedByPerson);

  // The same message id passes through again, and the PC's `duplicate` reaches the caller.
  const again = await call('POST', `${chats}/${CHAT}/messages`, message);
  assert.deepEqual(again.body, { seq: 1, duplicate: true });
  assert.deepEqual(relay.asked.at(-1), { op: 'send', chatId: CHAT, ...message });

  // Bad input stops here. A folder never goes to the PC.
  const before = relay.asked.length;
  const bad: [string, string, unknown?][] = [
    ['POST', chats, { ...open, folder: 'C:\\' }],
    ['POST', chats, { ...open, ai: 'other' }],
    ['POST', chats, { ...open, project: 'a b' }],
    ['POST', chats, { ...open, project: '' }],
    ['POST', chats, { ...open, project: null }],
    ['POST', chats, { ...open, chatId: 'one' }],
    ['POST', `${chats}/one/messages`, message],
    ['POST', `${chats}/${CHAT}/messages`, { ...message, messageId: WORD }],
    ['POST', `${chats}/${CHAT}/messages`, { ...message, text: '' }],
    ['POST', `${chats}/${CHAT}/messages`, { ...message, text: 'é'.repeat(32 * 1024 + 1) }],
    ['POST', `${chats}/${CHAT}/messages`, { ...message, [WORD]: WORD }],
    ['POST', `${chats}/${CHAT}/messages`, `{"text":"${WORD}`],
    ['POST', `${chats}/${CHAT}/messages`, `{"text":"${WORD.repeat(300_000)}"}`],
    ['GET', `${chats}/${CHAT}/events?after=-1`],
    ['GET', `${chats}/${CHAT}/events?after=1.5`],
    ['GET', `${chats}/stream?chat=${WORD}`],
    ['GET', `${base}/one/chats`],
    ['POST', `${chats}/one/answer`, answer],
    ['POST', `${chats}/${CHAT}/answer`, { ...answer, requestId: 'one' }],
    ['POST', `${chats}/${CHAT}/answer`, { requestId: answer.requestId }],
    ['POST', `${chats}/${CHAT}/answer`, { ...answer, optionId: '' }],
    ['POST', `${chats}/${CHAT}/answer`, { ...answer, optionId: 'a'.repeat(201) }],
    ['POST', `${chats}/${CHAT}/answer`, { ...answer, optionId: 1 }],
    ['POST', `${chats}/${CHAT}/answer`, { ...answer, mode: 'full' }],
    ['POST', `${chats}/one/mode`, { mode: 'full' }],
    ['POST', `${chats}/${CHAT}/mode`, { mode: 'auto' }],
    ['POST', `${chats}/${CHAT}/mode`, {}],
    ['POST', `${chats}/${CHAT}/mode`, { mode: 'full', [WORD]: WORD }],
  ];
  for (const [method, url, body] of bad) {
    const got = await call(method, url, body);
    assert.ok(got.status >= 400, `${method} ${url.slice(-60)} ${got.status}`);
    if (/\/(answer|mode)$/.test(url)) assert.equal(got.status, 400, url);
  }
  assert.equal(relay.asked.length, before);
  const full = { messageId: randomUUID(), text: 'é'.repeat(32 * 1024) };
  assert.equal((await call('POST', `${chats}/${CHAT}/messages`, full)).status, 201);

  // Every way the relay or the PC can say no.
  const send = `${chats}/${CHAT}/messages`;
  const faults: [NonNullable<FakeRelay['fault']>, keyof typeof APP_ERRORS][] = [
    ['offline', 'CHAT_PC_OFFLINE'],
    ['not_owner', 'CHAT_PC_OFFLINE'],
    ['unsupported', 'CHAT_PC_OUTDATED'],
    ['silent', 'CHAT_NO_ANSWER'],
    ['hang', 'CHAT_NO_ANSWER'],
    ['broken', 'CHAT_PC_OFFLINE'],
    [{ code: 'chats_off' }, 'CHATS_OFF'],
    [{ code: 'chat_not_found' }, 'CHAT_NOT_FOUND'],
    [{ code: 'something_new' }, 'CHAT_REFUSED_BAD_REQUEST'],
    [{ code: 'toString' }, 'CHAT_REFUSED_BAD_REQUEST'],
    ...[
      'paused', 'too_old', 'bad_request', 'text_too_long', 'project_not_allowed', 'folder_missing',
      'ai_missing', 'chat_busy', 'read_only', 'no_stop_key', 'not_saved', 'question_over', 'mode_not_changed',
      'chat_closed', 'not_taken',
    ].map((code): [{ code: string }, keyof typeof APP_ERRORS] => [
      { code },
      `CHAT_REFUSED_${code.toUpperCase()}` as keyof typeof APP_ERRORS,
    ]),
  ];
  for (const [fault, error] of faults) {
    relay.fault = fault;
    const asked: number = relay.asked.length;
    await refused(error, 'POST', send, message);
    assert.equal(relay.asked.length, asked + 1, 'never repeated here');
  }
  relay.fault = null;
  const codes = Object.values(APP_ERRORS).map((error) => error.code);
  assert.equal(new Set(codes).size, codes.length, 'error codes are unique');
  env.ARC_CONTROL_INTERNAL_TOKEN = undefined;
  await refused('CHAT_PC_OFFLINE', 'GET', chats);
  env.ARC_CONTROL_INTERNAL_TOKEN = TOKEN;

  // The stream: history first, page by page, then live.
  relay.events = [];
  for (let i = 0; i < 8; i++) relay.add(WORD);
  const reader = await Reader.open(`${chats}/stream?chat=${CHAT}`);
  assert.equal(reader.response.headers.get('content-type'), 'text/event-stream');
  assert.equal(reader.response.headers.get('x-accel-buffering'), 'no');
  await until('history', () => reader.seqs().length === 8);
  assert.deepEqual(reader.messages.find((m) => m.type !== 'heartbeat'), {
    type: 'pc',
    id: undefined,
    data: { online: true, chats: true },
  });
  relay.say();
  relay.push({ type: 'event', chatId: randomUUID(), event: { seq: 99 } });
  relay.push({ type: 'chat', chat: { id: CHAT } });
  await until('live', () => reader.seqs().length === 9 && reader.of('chat').length === 1);
  // Twice the same, lagged, and a gap.
  relay.push({ type: 'event', chatId: CHAT, event: relay.events[8] });
  for (let i = 0; i < 5; i++) relay.add();
  relay.push({ type: 'lagged' });
  await until('after lagged', () => reader.seqs().length === 14);
  for (let i = 0; i < 4; i++) relay.add();
  relay.say();
  await until('after a gap', () => reader.seqs().length === 19);

  // The relay stream breaks in the middle, and the PC goes on.
  for (const upstream of relay.readers) upstream.destroy();
  relay.readers.clear();
  for (let i = 0; i < 4; i++) relay.add();
  await until('told offline', () => reader.of('pc').some((m) => m.data.online === false));
  await until('after the break', () => reader.seqs().length === 23);

  // The relay restarts.
  const offlines = () => reader.of('pc').filter((m) => m.data.online === false).length;
  const told = offlines();
  await relay.stop();
  for (let i = 0; i < 3; i++) relay.add();
  await sleep(300);
  assert.equal(offlines(), told + 1, 'told once, not at every try');
  await relay.start();
  await until('after the restart', () => reader.seqs().length === 26);

  // The PC is offline and comes back: the reading waits for it.
  relay.pc = { online: false, chats: null };
  relay.push({ type: 'pc', ...relay.pc });
  relay.add();
  relay.pc = { online: true, chats: true };
  relay.push({ type: 'pc', ...relay.pc });
  await until('PC back', () => reader.seqs().length === 27);

  // A line and a character that arrive in pieces.
  const line = Buffer.from(`${JSON.stringify({ type: 'event', chatId: CHAT, event: relay.add('é€') })}\n`);
  const cut = line.indexOf(0xe2) + 1;
  for (const upstream of relay.readers) upstream.write(line.subarray(0, cut));
  await sleep(40);
  for (const upstream of relay.readers) upstream.write(line.subarray(cut));
  await until('cut line', () => reader.seqs().length === 28);
  assert.equal(reader.of('event').at(-1)!.data.text, 'é€');

  assert.deepEqual(reader.seqs(), upTo(28), 'none missing, none twice, in order');
  assert.ok(reader.messages.every((m) => (m.type === 'event' ? m.id === String(m.data.seq) : m.id === undefined)));
  await until('heartbeat', () => reader.of('heartbeat').length > 0);

  // Leaving closes the relay stream.
  reader.leave();
  await until('relay stream closed', () => relay.readers.size === 0);

  // `after`, and `Last-Event-ID` winning over it.
  const later = await Reader.open(`${chats}/stream?chat=${CHAT}&after=20`);
  await until('after', () => later.seqs().length === 8);
  assert.deepEqual(later.seqs(), upTo(28, 21));
  const resumed = await Reader.open(`${chats}/stream?chat=${CHAT}&after=2`, { 'Last-Event-ID': '26' });
  await until('last event id', () => resumed.seqs().length === 2);
  assert.deepEqual(resumed.seqs(), [27, 28]);
  // Without a chat: no events.
  const plain = await Reader.open(`${chats}/stream`);
  await until('plain', () => plain.of('pc').length === 1);
  relay.say();
  relay.push({ type: 'chat', chat: { id: CHAT } });
  await until('plain chat', () => plain.of('chat').length === 1);
  assert.equal(plain.of('event').length, 0);

  // Revoked or given to another owner while open: the streams end.
  machine.revokedAt = new Date();
  await until('ended when revoked', () => later.ended && resumed.ended && plain.ended && relay.readers.size === 0);
  machine.revokedAt = null;
  const theirs = await Reader.open(`${chats}/stream`);
  await until('open', () => theirs.of('pc').length === 1);
  machine.ownerUserId = STRANGER;
  await until('ended for the former owner', () => theirs.ended && relay.readers.size === 0);
  machine.ownerUserId = OWNER;

  // No timer of a stream is left, also when the browser leaves while the relay is away.
  const timers = () => process.getActiveResourcesInfo().filter((name) => name === 'Timeout').length;
  await sleep(500);
  const idle = timers();
  await relay.stop();
  const alone = await Reader.open(`${chats}/stream?chat=${CHAT}`);
  await until('offline', () => alone.of('pc').length === 1);
  alone.leave();
  await sleep(500);
  assert.ok(timers() <= idle, `timers left: ${timers()} > ${idle}`);

  await app.close();
  outputs.forEach((restore) => restore());
  const output = printed.join('');
  assert.ok(output.includes('arc-control chat') || output.includes('Nest'), 'the log was captured');
  assert.ok(!output.includes(WORD), 'a word of a chat was printed');
  console.log('chats.check ok');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
