const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { DataSource } = require('typeorm');
const {
  WorkflowRevisions,
  validateDraft,
} = require('../dist/workflows/revisions');
const {
  Workflow,
  WorkflowRevision,
  WorkflowScreenVersion,
} = require('../dist/workflows/workflow.entity');
const {
  WorkflowRevisions1790901200000,
} = require('../dist/migrations/1790901200000-WorkflowRevisions');

const step = {
  id: 'checkout',
  action: 'click',
  target: 'Place order',
  screenId: 'cart',
  preconditions: ['Cart has items'],
  outcome: {
    expected: ['Receipt visible'],
    forbidden: ['Duplicate order'],
    deadlineMs: 3000,
  },
  checkpoint: 'automatic',
  requiresAi: false,
  includeInClef: true,
  onTargetChange: 'manual',
  sideEffects: ['order'],
};
const draft = {
  module: 'Forma',
  journey: 'Guest checkout',
  entry: 'checkout',
  screens: [{ id: 'cart', version: 1, description: 'Order summary' }],
  steps: [step, { ...step, id: 'receipt', action: 'pass' }],
  edges: [{ from: 'checkout', to: 'receipt', condition: 'Order accepted' }],
  personaRefs: ['guest'],
  environmentRef: 'sandbox',
  setupRef: 'seed',
  mode: 'offline',
  budgets: { maxSteps: 10, timeoutMs: 30000 },
  provenance: 'recorded',
};
validateDraft(draft);
const pin = { stepId: 'checkout', errorCode: 'api-check', observedValue: '500' };
validateDraft({ ...draft, expectedFailure: pin });
for (const change of [
  (d) => (d.expectedFailure = { ...pin, stepId: 'unknown' }),
  (d) => (d.expectedFailure = { ...pin, observedValue: '500 extra' }),
  (d) => (d.expectedFailure = { ...pin, errorCode: 'text', observedValue: 'token=unsafe' }),
  (d) => (d.expectedFailure = { ...pin, errorCode: 'missing' }),
  (d) => (d.steps[0].includeInClef = 'true'),
  (d) => (d.steps[0].onTargetChange = 'skip'),
  (d) => (d.edges[0].to = 'unknown'),
  (d) => (d.edges = []),
  (d) => d.edges.push({ ...d.edges[0], to: 'checkout' }),
  (d) => (d.steps[0].outcome.expected = []),
  (d) => (d.steps[0].outcome.forbidden = []),
  (d) => delete d.steps[0].requiresAi,
  (d) => (d.steps[0].password = 'plaintext'),
  (d) => (d.steps[0].target = 'password=hunter2'),
  (d) => (d.steps[1].id = 'checkout'),
]) {
  const invalid = structuredClone(draft);
  change(invalid);
  assert.throws(
    () => validateDraft(invalid),
    (e) => e.status === 400,
  );
}
validateDraft({
  ...draft,
  edges: [
    ...draft.edges,
    { from: 'checkout', to: 'checkout', condition: 'Retry', maxVisits: 2 },
  ],
});

async function check(db) {
  const project = randomUUID(),
    workflow = randomUUID(),
    user = randomUUID();
  await db.query('INSERT INTO projects VALUES ($1)', [project]);
  await db.query('INSERT INTO users VALUES ($1)', [user]);
  const access = {
    async assertProjectAccess(u, p) {
      assert.equal(u, user);
      if (p !== project) throw Error('foreign');
    },
  };
  const service = new WorkflowRevisions(db, access);
  const save = (base, d = draft, p = project) =>
    service.saveRevision(p, workflow, base, d, user);
  let fourth;
  for (let i = 0; i < 4; i++) fourth = await save(i);
  await db.manager.update(Workflow, { id: workflow }, { publishedRevision: 4 });
  const results = await Promise.allSettled([save(4), save(4)]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(results.find((r) => r.status === 'rejected').reason.status, 409);
  assert.deepEqual(
    await service.getRevision(project, workflow, 4, user),
    fourth,
  );
  assert.deepEqual(await service.resolve(project, user, 'all'), [fourth]);
  assert.deepEqual(await service.resolve(project, user, [fourth.id]), [fourth]);
  await assert.rejects(
    service.getRevision(randomUUID(), workflow, 4, user),
    /foreign/,
  );
  await assert.rejects(save(5, draft, randomUUID()), /foreign/);
  await assert.rejects(
    save(5, {
      ...draft,
      screens: [{ ...draft.screens[0], description: 'changed' }],
    }),
    (e) => e.status === 409,
  );
}

// Run migrations and concurrent writers against an isolated local cluster.
async function main() {
  const { execFileSync } = require('node:child_process');
  const fs = require('node:fs');
  const path = require('node:path');
  const root = fs.mkdtempSync(
    path.join(require('node:os').tmpdir(), 'workflow-'),
  );
  const data = path.join(root, 'data');
  const pgRoot = path.join(process.env.ProgramFiles || '', 'PostgreSQL');
  const version =
    process.platform === 'win32' &&
    fs.existsSync(pgRoot) &&
    fs
      .readdirSync(pgRoot)
      .sort()
      .reverse()
      .find((v) => fs.existsSync(path.join(pgRoot, v, 'bin', 'initdb.exe')));
  const bin = version ? path.join(pgRoot, version, 'bin') : '';
  const pg = (tool, ...args) =>
    execFileSync(path.join(bin, tool), ['-D', data, ...args], {
      windowsHide: true,
      stdio: 'ignore',
    });
  const password = randomUUID();
  const pwFile = path.join(root, 'password');
  fs.writeFileSync(pwFile, password, { mode: 0o600 });
  const port = require('node:crypto').randomInt(49152, 65535);
  try {
    pg(
      'initdb',
      '-U',
      'postgres',
      '-A',
      'scram-sha-256',
      '--pwfile',
      pwFile,
      '-E',
      'UTF8',
      '--no-locale',
    );
    pg(
      'pg_ctl',
      '-l',
      path.join(root, 'log'),
      '-o',
      '-h 127.0.0.1 -p ' + port,
      '-w',
      'start',
    );
    try {
      const db = await new DataSource({
        type: 'postgres',
        host: '127.0.0.1',
        port,
        username: 'postgres',
        password,
        database: 'postgres',
        entities: [Workflow, WorkflowRevision, WorkflowScreenVersion],
      }).initialize();
      try {
        await db.query(
          'CREATE TABLE projects(id uuid PRIMARY KEY); CREATE TABLE users(id uuid PRIMARY KEY)',
        );
        const migration = new WorkflowRevisions1790901200000();
        await migration.up(db);
        await check(db);
        await migration.down(db);
      } finally {
        await db.destroy();
      }
    } finally {
      pg('pg_ctl', '-m', 'fast', '-w', 'stop');
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
