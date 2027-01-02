// The whole AppModule on a throwaway local PostgreSQL (scripts/pg-cluster.js): the ideas are wired in,
// and every route answers over HTTP. Only the file storage is a stand-in.
const assert = require('node:assert/strict');
const { ValidationPipe } = require('@nestjs/common');
const { NestFactory } = require('@nestjs/core');
const { DataSource } = require('typeorm');
const { withCluster } = require('./pg-cluster');

const WEB = 'http://localhost:5173';

withCluster(async (options) => {
  Object.assign(process.env, {
    NODE_ENV: 'test',
    DB_HOST: options.host, DB_PORT: String(options.port), DB_USERNAME: options.username,
    DB_PASSWORD: options.password, DB_DATABASE: options.database, DB_SYNCHRONIZE: 'true', DB_MIGRATE_ON_START: 'false',
    JWT_SECRET: 'self-check', JWT_EXPIRES_IN: '1h', ADMIN_USERNAME: 'wes', ADMIN_PASSWORD: 'self-check-only', CORS_ORIGIN: WEB,
  });
  const { MinioStorageService } = require('../dist/storage/minio-storage.service');
  MinioStorageService.prototype.onModuleInit = async () => {};
  const { AppModule } = require('../dist/app.module');
  const { appError } = require('../dist/errors/app-errors');
  const { DesignService } = require('../dist/design/design.service');
  const { WireframesService } = require('../dist/wireframes/wireframes.service');
  const { GoalsEventsService } = require('../dist/goals/goals-events.service');

  const app = await NestFactory.create(AppModule, { logger: ['error'] });
  try {
    // As in main.ts.
    app.useGlobalPipes(new ValidationPipe({
      whitelist: true, forbidNonWhitelisted: true, transform: true, exceptionFactory: () => appError('VAL_REQUEST'),
    }));
    await app.listen(0, '127.0.0.1');
    const url = await app.getUrl();

    let token;
    const call = async (method, path, { body, person = true, ok = true } = {}) => {
      const res = await fetch(url + path, {
        method,
        headers: {
          ...(token && { authorization: `Bearer ${token}` }),
          ...(body && { 'content-type': 'application/json' }),
          ...(person ? { origin: WEB } : { 'x-arc-source': 'mcp' }),
        },
        body: body && JSON.stringify(body),
      });
      const text = await res.text();
      const data = text && JSON.parse(text);
      if (ok) assert.ok(res.ok, `${method} ${path}: ${res.status} ${text}`);
      return ok ? data : res.status;
    };
    token = (await call('POST', '/auth/login', { body: { username: 'wes', password: 'self-check-only' } })).access_token;
    assert.ok(token);

    // One event bus for all of them, or the open page hears nothing.
    const bus = app.get(GoalsEventsService, { strict: false });
    for (const service of [DesignService, WireframesService]) assert.equal(app.get(service, { strict: false }).events, bus);
    const heard = [];
    bus.events$.subscribe((event) => heard.push(event.type));

    const db = app.get(DataSource);
    const org = await db.getRepository('Organization').save({ name: 'Org', slug: 'org' });
    const project = await db.getRepository('Project').save({
      organizationId: org.id, name: 'Arc', acronym: 'arc', nextTaskNumber: 1, goalsSince: new Date(),
    });
    const base = `/organizations/${org.id}/projects/${project.id}/ideas`;
    const ai = { person: false };

    const made = await call('POST', base, { ...ai, body: { title: 'Dark mode', text: 'I suggest it', agent: 'Claude' } });
    const other = await call('POST', base, { ...ai, body: { title: 'Light mode', agent: 'Claude' } });
    assert.equal((await call('GET', base)).items.length, 2);
    assert.equal((await call('GET', '/ideas')).items.length, 2);
    assert.equal((await call('GET', `/ideas/${made.id}`)).turns[0].author_name, 'Claude');
    assert.equal((await call('PATCH', `${base}/${made.id}`, { ...ai, body: { base_revision: 1, summary: 'At night' } })).revision, 2);
    assert.equal((await call('POST', `${base}/${made.id}/turns`, { body: { text: 'Yes' } })).turns.at(-1).author_kind, 'person');
    assert.ok((await call('POST', `${base}/talk-text`, { body: { tool: 'codex' } })).text.startsWith('$arc-todo-goals'));

    const wireframe = await call('POST', `/organizations/${org.id}/projects/${project.id}/wireframes`, {
      ...ai, body: { title: 'Night', idea_id: made.id },
    });
    assert.deepEqual((await call('GET', `${base}/${made.id}`)).links.map((l) => l.ref_id), [wireframe.id]);

    // Question pages name their idea, and an answer given there reaches it.
    const pages = `/organizations/${org.id}/projects/${project.id}/discussions`;
    const question = { id: 'q', kind: 'choice', question: 'Where?', options: [{ id: 'a', label: 'Menu' }] };
    const asked = await call('POST', pages, { ...ai, body: { title: 'Where', blocks: [question], idea_ids: [made.id] } });
    assert.deepEqual(asked.idea_ids, [made.id]);
    const events = [];
    const listening = bus.events$.subscribe((event) => events.push(event));
    await call('PATCH', `${pages}/${asked.id}/answers`, { body: { q: { value: 'a' } } });
    assert.deepEqual(events, [{ type: 'idea', projectId: project.id, ideaId: made.id }]);
    const off = await call('PUT', `${pages}/${asked.id}`, { ...ai, body: { base_revision: 1, idea_ids: [other.id] } });
    assert.deepEqual(off.idea_ids, [other.id]);
    await call('PUT', `${pages}/${asked.id}`, { ...ai, body: { base_revision: 2, idea_ids: [] } });

    const own = (await call('GET', `${base}/${made.id}`)).page.id;
    await call('PUT', `${pages}/${own}`, { ...ai, body: { base_revision: 1, blocks: [question] } });
    events.length = 0;
    await call('PATCH', `${pages}/${own}/answers`, { body: { q: { value: 'a' } } });
    assert.deepEqual(events.map((e) => e.ideaId), [made.id]);
    assert.deepEqual((await call('GET', `/ideas/${made.id}`)).page.summary.answers.map((a) => a.answer), ['Menu']);
    listening.unsubscribe();

    // Only a person ends an idea.
    for (const [method, path] of [['POST', '/goal'], ['DELETE', ''], ['POST', '/restore']]) {
      assert.equal(await call(method, `${base}/${made.id}${path}`, { ...ai, ok: false }), 403);
    }
    // One press sends no body; the reason may follow.
    await call('DELETE', `${base}/${made.id}`);
    assert.deepEqual((await call('GET', `${base}/refused`)).items, [{ title: 'Dark mode', reason: null }]);
    await call('DELETE', `${base}/${made.id}`, { body: { reason: 'Too much work' } });
    assert.equal((await call('GET', `${base}/refused`)).items[0].reason, 'Too much work');
    assert.equal(await call('GET', `/ideas/${made.id}`, { ok: false }), 404);
    await call('POST', `${base}/${made.id}/restore`);

    const both = await call('POST', `${base}/combine`, { body: { idea_ids: [made.id, other.id], title: 'Two looks' } });
    assert.deepEqual((await call('GET', base)).items.map((i) => i.id), [both.id]);

    // Two presses at once: one goal, and it is saved through the normal goal routes too.
    const presses = await Promise.all([1, 2].map(() => call('POST', `${base}/${both.id}/goal`)));
    assert.equal(presses[0].goal.id, presses[1].goal.id);
    const plain = await call('POST', `/organizations/${org.id}/projects/${project.id}/goals`, { body: { items: [{ title: 'Plain', lines: ['Works'] }] } });
    assert.equal(plain.items[0].title, 'Plain');
    const goals = (await call('GET', '/goals')).items.map((g) => g.title).sort();
    assert.deepEqual(goals, ['Plain', 'Two looks']);
    assert.ok(heard.includes('idea') && heard.includes('goal'));
    console.log('ideas boot: ok');
  } finally {
    await app.close();
  }
}).then(() => process.exit(0), (error) => {
  console.error(error);
  process.exit(1);
});
