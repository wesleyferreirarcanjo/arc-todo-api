// Boots a throwaway local PostgreSQL cluster (scripts/pg-cluster.js); never point it at a shared database.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { DataSource } = require('typeorm');
const { WorkflowsService } = require('../dist/workflows/workflows.service');
const { FlowCoverageService } = require('../dist/workflows/flow-coverage.service');
const { WorkflowRevisions } = require('../dist/workflows/revisions');
const entities = require('../dist/workflows/workflow.entity');
const { WorkflowRevisions1790901200000 } = require('../dist/migrations/1790901200000-WorkflowRevisions');
const { WorkflowProjectLinks1790902118000 } = require('../dist/migrations/1790902118000-WorkflowProjectLinks');
const { ProjectProduct1790900500000 } = require('../dist/migrations/1790900500000-ProjectProduct');
const { ProductMaps1790900600000 } = require('../dist/migrations/1790900600000-ProductMaps');
const { WorkflowFlows1790902161000 } = require('../dist/migrations/1790902161000-WorkflowFlows');
const { ForbiddenException, Module, ValidationPipe } = require('@nestjs/common');
const { NestFactory } = require('@nestjs/core');
const { JwtAuthGuard } = require('../dist/auth/jwt-auth.guard');
const { ProjectAccessService } = require('../dist/projects/project-access.service');
const { WorkflowsModule } = require('../dist/workflows/workflows.module');
const { withCluster } = require('./pg-cluster');

const step = {
  id: 'open', action: 'navigate', target: '/tasks', screenId: 'board', preconditions: [],
  outcome: { expected: ['Board visible'], forbidden: ['Error page'], deadlineMs: 3000 },
  checkpoint: 'none', requiresAi: false, sideEffects: [],
};
const draft = (journey) => ({
  module: 'Tasks', journey, entry: 'open',
  screens: [{ id: 'board', version: 1, description: 'Board' }],
  steps: [step, { ...step, id: 'done', action: 'pass' }],
  edges: [{ from: 'open', to: 'done', condition: 'Opened' }],
  personaRefs: ['member'], environmentRef: 'test', setupRef: 'seed', mode: 'offline',
  budgets: { maxSteps: 10, timeoutMs: 30000 }, provenance: 'authored',
});
const status = (code) => (e) => e.status === code;

// The real controllers and providers of WorkflowsModule; only the login and the project access are stand-ins.
async function serve(db, access) {
  JwtAuthGuard.prototype.canActivate = (context) => {
    const req = context.switchToHttp().getRequest();
    req.user = { id: req.headers['x-user'] };
    return !!req.user.id;
  };
  class CheckModule {}
  Module({
    controllers: Reflect.getMetadata('controllers', WorkflowsModule),
    providers: [
      ...Reflect.getMetadata('providers', WorkflowsModule),
      { provide: DataSource, useValue: db },
      { provide: ProjectAccessService, useValue: access },
    ],
  })(CheckModule);
  const app = await NestFactory.create(CheckModule, { logger: ['error'] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  await app.listen(0, '127.0.0.1');
  return app;
}

async function check(db) {
  const [project, other, owner, member, outsider] = Array.from({ length: 5 }, randomUUID);
  await db.query("INSERT INTO projects VALUES ($1,'Arc'),($2,'Other')", [project, other]);
  await db.query(
    'INSERT INTO users VALUES ($1,$2,true),($3,NULL,false),($4,NULL,false)',
    [owner, 'wesleyferreirarcanjo@gmail.com', member, outsider],
  );
  const access = {
    async assertProjectAccess(user) {
      if (user === outsider) throw new ForbiddenException();
    },
    listAccessibleProjects: async () => [{ id: project, name: 'Arc', organizationId: 'org' }],
  };
  const revisions = new WorkflowRevisions(db, access);
  const library = new WorkflowsService(db, access, revisions);
  const service = new FlowCoverageService(db, access, revisions);

  const map = (id, name) =>
    db.query('INSERT INTO project_products (project_id, map_id, name) VALUES ($1,$2,$3)', [project, id, name]);
  const record = (mapId, id, kind, parent, cases) =>
    db.query(
      `INSERT INTO project_product_records (project_id, map_id, id, kind, parent_id, title, body, hash)
       VALUES ($1,$2,$3,$4,$5,$3,$6,'h')`,
      [project, mapId, id, kind, parent, cases ? { cases: cases.map((c) => ({ id: c, label: 'Case ' + c })) } : {}],
    );
  await map('todo', 'Arc Todo');
  await map('extension', 'Arc Extension');
  await map('empty', 'Nothing yet');
  await record('todo', 'board', 'module', null);
  await record('todo', 'create', 'feature', 'board', ['ok', 'cancel', 'offline']);
  await record('todo', 'move', 'feature', 'board');
  await record('extension', 'capture', 'feature', null);

  const create = async (name) => (await library.createWorkflow(owner, draft(name), [project])).workflowId;
  const [opens, creates, captures] = [await create('Opens form'), await create('Creates task'), await create('Captures')];
  const foreign = (await library.createWorkflow(owner, draft('Elsewhere'), [other])).workflowId;
  const revisionOf = async (id) =>
    (await db.query('SELECT id, revision FROM workflow_revisions WHERE workflow_id=$1 ORDER BY revision DESC', [id]))[0];
  let minute = 0;
  const run = async (workflow, user, statuses, active = false) =>
    db.query('INSERT INTO qa_runs VALUES ($1,$2,$3,$4,$5,$6)', [
      randomUUID(), project, user, active,
      { revision: { id: (await revisionOf(workflow)).id }, branches: statuses.map((s) => ({ status: s })) },
      new Date(Date.UTC(2026, 0, 1, 0, minute++)),
    ]);
  const flow = async (user, feature, caseId) =>
    (await service.read(user, project, 'todo')).modules
      .flatMap((m) => m.features).find((f) => f.id === feature).flows.find((f) => f.caseId === caseId);
  const counts = async (user = owner) => {
    const { total, covered, skipped, percent } = await service.read(user, project, 'todo');
    return [total, covered, skipped, percent];
  };

  // Who may read and write.
  for (const mapId of [undefined, 'todo']) await assert.rejects(service.read(outsider, project, mapId), status(403));
  assert.deepEqual(await counts(member), [4, 0, 0, 0]);
  await assert.rejects(service.read(owner, project, 'nope'), status(404));
  await assert.rejects(service.read(owner, project, ['todo']), status(400));
  await assert.rejects(service.saveFlows(member, project, creates, 'todo', []), status(403));
  await assert.rejects(
    service.saveSkip(member, project, 'todo', { featureId: 'move' }, 'No screen'), status(403));

  // Only the named flow counts, and linking keeps the revision and its result.
  await run(opens, owner, ['passed']);
  await run(creates, owner, ['passed']);
  const before = await revisionOf(creates);
  await service.saveFlows(owner, project, opens, 'todo', [{ featureId: 'create', caseId: 'cancel' }]);
  assert.deepEqual(await counts(), [4, 1, 0, 25]);
  assert.equal((await flow(owner, 'create', 'ok')).state, 'missing');
  await service.saveFlows(owner, project, creates, 'todo', [
    { featureId: 'create', caseId: 'ok' }, { featureId: 'create', caseId: 'ok' }, { featureId: 'move' },
  ]);
  assert.deepEqual(await revisionOf(creates), before);
  assert.deepEqual(await counts(), [4, 3, 0, 75]);
  // Each person sees their own latest run.
  assert.deepEqual(await counts(member), [4, 0, 0, 0]);
  assert.equal((await flow(member, 'create', 'ok')).state, 'none');

  // A newer run that did not pass takes the cover away; coverage and the list agree.
  for (const [statuses, active, state] of [[['passed'], true, 'running'], [['passed', 'failed'], false, 'failed'], [['stopped'], false, 'blocked']]) {
    await run(creates, owner, statuses, active);
    const shown = await flow(owner, 'create', 'ok');
    assert.equal(shown.state, state);
    const listed = (await library.listWorkflows(project, '', '', undefined, 10, owner)).summaries
      .find((w) => w.workflowId === creates);
    assert.deepEqual(
      [shown.workflows[0].lastResult, shown.workflows[0].lastRunId], [listed.lastResult, listed.lastRunId]);
  }
  await run(creates, owner, ['passed']);

  // A refused save leaves the old links.
  const saved = () => db.query('SELECT * FROM workflow_flows ORDER BY workflow_id, feature_id, case_id');
  const links = await saved();
  for (const bad of [{ featureId: 'create', caseId: 'nope' }, { featureId: 'create' }, { featureId: 'board' }, { featureId: 'move', caseId: 'ok' }, null])
    await assert.rejects(
      service.saveFlows(owner, project, creates, 'todo', [{ featureId: 'create', caseId: 'cancel' }, bad]), status(400));
  await assert.rejects(service.saveFlows(owner, project, creates, 'todo', 'create'), status(400));
  await assert.rejects(
    service.saveFlows(owner, project, creates, 'todo', Array(501).fill({ featureId: 'move' })), status(400));
  await assert.rejects(service.saveFlows(owner, project, creates, 'nope', []), status(404));
  await assert.rejects(service.saveFlows(owner, project, foreign, 'todo', []), status(404));
  assert.deepEqual(await saved(), links);

  // A flow no screen can show leaves the total, with its reason; null brings it back.
  const offline = { featureId: 'create', caseId: 'offline' };
  for (const bad of ['', '  ', 'x'.repeat(301), undefined, 7])
    await assert.rejects(service.saveSkip(owner, project, 'todo', offline, bad), status(400));
  await assert.rejects(
    service.saveSkip(owner, project, 'todo', { featureId: 'create', caseId: 'nope' }, 'No screen'), status(400));
  await service.saveSkip(owner, project, 'todo', offline, 'Internal rule');
  await service.saveSkip(owner, project, 'todo', offline, 'No screen shows it');
  assert.deepEqual(await counts(), [3, 3, 1, 100]);
  assert.equal((await flow(owner, 'create', 'offline')).reason, 'No screen shows it');
  await service.saveSkip(owner, project, 'todo', offline, null);
  assert.deepEqual(await counts(), [4, 3, 0, 75]);

  // Forgotten workflows are listed; one that covers another app is not forgotten.
  const forgotten = async (mapId) => (await service.read(owner, project, mapId)).unlinked.map((w) => w.workflowId);
  assert.deepEqual(await forgotten('todo'), [captures]);
  await service.saveFlows(owner, project, captures, 'extension', [{ featureId: 'capture' }]);
  assert.deepEqual(await forgotten('todo'), []);
  assert.deepEqual(await forgotten('extension'), []);

  // The same through HTTP: routes, status codes and bodies.
  const app = await serve(db, access);
  try {
    const root = (await app.getUrl()) + `/projects/${project}/workflows/`;
    const http = async (user, method, path, body) => {
      const res = await fetch(root + path, {
        method, headers: { 'x-user': user, 'content-type': 'application/json' }, body: body && JSON.stringify(body),
      });
      return { status: res.status, cache: res.headers.get('cache-control'), body: await res.json() };
    };
    const one = await http(owner, 'GET', 'coverage?mapId=todo');
    assert.deepEqual([one.status, one.cache], [200, 'private, no-store']);
    assert.deepEqual(one.body, JSON.parse(JSON.stringify(await service.read(owner, project, 'todo'))));
    assert.equal((await http(member, 'GET', 'coverage')).body.apps.length, 3);
    assert.equal((await http(outsider, 'GET', 'coverage')).status, 403);
    for (const [path, code] of [['nope', 404], ['a&mapId=b', 404], ['%00', 400]])
      assert.equal((await http(owner, 'GET', 'coverage?mapId=' + path)).status, code);
    const body = { mapId: 'todo', flows: [{ featureId: 'create', caseId: 'ok' }] };
    assert.equal((await http(member, 'PUT', creates + '/flows', body)).status, 403);
    assert.equal((await http(owner, 'PUT', creates + '/flows', body)).status, 200);
    assert.deepEqual(await counts(), [4, 2, 0, 50]);
    body.flows.push({ featureId: 'move' });
    assert.equal((await http(owner, 'PUT', creates + '/flows', body)).status, 200);
    const skip = { mapId: 'todo', featureId: 'move', caseId: '', reason: 'No screen' };
    assert.equal((await http(member, 'PUT', 'flow-skips', skip)).status, 403);
    assert.equal((await http(owner, 'PUT', 'flow-skips', { ...skip, reason: 'a\0b' })).status, 400);
    assert.equal((await http(owner, 'PUT', 'flow-skips', skip)).status, 200);
    assert.deepEqual(await counts(), [3, 2, 1, 66]);
    assert.equal((await http(owner, 'PUT', 'flow-skips', { ...skip, reason: null })).status, 200);
    assert.deepEqual(await counts(), [4, 3, 0, 75]);
  } finally {
    await app.close();
  }

  // The map is the only list of flows.
  await service.saveSkip(owner, project, 'todo', offline, 'No screen shows it');
  await record('todo', 'delete', 'feature', 'board');
  assert.deepEqual(await counts(), [4, 3, 1, 75]);
  await db.query(
    `UPDATE project_product_records SET body='{"cases":[{"id":"cancel","label":"Cancel"}]}' WHERE map_id='todo' AND id='create'`);
  assert.deepEqual(await counts(), [3, 2, 0, 66]);
  assert.deepEqual(
    (await service.read(owner, project, 'todo')).stale, [{ featureId: 'create', caseId: 'ok', workflowId: creates }]);

  // A mark whose flow left the map can still be removed, once.
  await service.saveSkip(owner, project, 'todo', offline, null);
  await assert.rejects(service.saveSkip(owner, project, 'todo', offline, null), status(400));

  assert.deepEqual((await service.read(owner, project)).apps, [
    { mapId: 'extension', name: 'Arc Extension', total: 1, covered: 0, skipped: 0, percent: 0 },
    { mapId: 'todo', name: 'Arc Todo', total: 3, covered: 2, skipped: 0, percent: 66 },
    { mapId: 'empty', name: 'Nothing yet', total: 0, covered: 0, skipped: 0, percent: null },
  ]);

  // Removing the workflow from the project, then the map, leaves nothing counting.
  await library.replaceLinks(owner, creates, []);
  assert.deepEqual(await counts(), [3, 1, 0, 33]);
  await db.query("DELETE FROM project_products WHERE map_id='todo'");
  assert.equal((await saved()).length, 1);
}

withCluster(async (options) => {
  const db = await new DataSource({
    ...options,
    entities: [entities.Workflow, entities.WorkflowProject, entities.WorkflowRevision, entities.WorkflowScreenVersion],
  }).initialize();
  try {
    await db.query(`CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
      CREATE TABLE projects (id uuid PRIMARY KEY, name text);
      CREATE TABLE users (id uuid PRIMARY KEY, sso_assign text, is_admin boolean NOT NULL DEFAULT false);
      CREATE TABLE qa_runs (id uuid, project_id uuid, user_id uuid, active boolean, state jsonb, created_at timestamptz);
      CREATE TABLE qa_environments (id uuid DEFAULT uuid_generate_v4(), project_id uuid, origins jsonb DEFAULT '[]', grants jsonb DEFAULT '[]');`);
    for (const Migration of [
      WorkflowRevisions1790901200000, WorkflowProjectLinks1790902118000,
      ProjectProduct1790900500000, ProductMaps1790900600000, WorkflowFlows1790902161000,
    ]) await new Migration().up(db);
    await check(db);
    await new WorkflowFlows1790902161000().down(db);
  } finally {
    await db.destroy();
  }
}).catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
