const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const { Module } = require('@nestjs/common');
const { NestFactory } = require('@nestjs/core');
const { DataSource } = require('typeorm');
const { Strategy, ExtractJwt } = require('passport-jwt');
const passport = require('passport');
const jwt = require('jsonwebtoken');
const { ManualReview, checklist } = require('../dist/qa-runs/manual-review');
const { ProjectAccessService } = require('../dist/projects/project-access.service');
const { ManualReview1790902143000 } = require('../dist/migrations/1790902143000-ManualReview');

async function withManualReview(run, origin = 'https://review.example.org') {
  const actor = randomUUID(), taskId = randomUUID(), projectId = randomUUID();
  const config = { ARC_REVIEW_TASK_ID: taskId, ARC_REVIEW_PROJECT_ID: projectId,
    ARC_REVIEW_USER_ID: actor, ARC_REVIEW_ORIGIN: origin, ARC_REVIEW_BUILD: 'fictional-inbox-v1' };
  const previous = { ...process.env };
  const secret = randomUUID(), password = randomUUID();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-manual-review-'));
  const data = path.join(dir, 'data');
  const file = path.join(dir, 'password');
  const pg = (name, args) => execFileSync(path.join(process.env.PGBIN || 'C:/Program Files/PostgreSQL/17/bin', name + '.exe'),
    ['-D', data, ...args], { windowsHide: true, stdio: ['ignore', 'ignore', 'inherit'] });
  let started = false, app, db;
  try {
    const probe = net.createServer();
    await new Promise((resolve, reject) => probe.once('error', reject).listen(0, '127.0.0.1', resolve));
    const port = probe.address().port;
    await new Promise(resolve => probe.close(resolve));
    fs.writeFileSync(file, password);
    pg('initdb', ['-U', 'postgres', '--auth=scram-sha-256', '--pwfile=' + file, '--no-sync', '--locale=C', '-E', 'UTF8']);
    fs.unlinkSync(file);
    pg('pg_ctl', ['-l', path.join(dir, 'pg.log'), '-o', '-h 127.0.0.1 -p ' + port, '-w', 'start']);
    started = true;
    db = await new DataSource({ type: 'postgres', host: '127.0.0.1', port, username: 'postgres',
      password, database: 'postgres' }).initialize();
    await db.query(`CREATE TABLE users(id uuid PRIMARY KEY);
      CREATE TABLE projects(id uuid PRIMARY KEY);
      CREATE TABLE project_members(project_id uuid, user_id uuid);
      CREATE TABLE tasks(id uuid PRIMARY KEY, project_id uuid, title text, task_number int, test_description text,
        status text DEFAULT 'qa_test', qa_checklist_state jsonb DEFAULT '{}', updated_at timestamptz DEFAULT now(),
        parent_task_id uuid, archived_in_cycle_id uuid, is_bug boolean DEFAULT false)`);
    await db.query('INSERT INTO users VALUES ($1)', [actor]);
    await db.query('INSERT INTO projects VALUES ($1)', [projectId]);
    await db.query('INSERT INTO project_members VALUES ($1,$2)', [projectId, actor]);
    await db.query("INSERT INTO tasks(id,project_id,title,task_number,test_description) VALUES ($1,$2,'Fictional inbox',1,$3)",
      [taskId, projectId, checklist]);
    await new ManualReview1790902143000().up(db);
    Object.assign(process.env, config);
    passport.use('jwt', new Strategy({ jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(), secretOrKey: secret },
      (payload, done) => done(null, { id: payload.sub })));
    const access = new ProjectAccessService({ findOne: async () => ({ isAdmin: false }) }, {
      findOne: async ({ where }) => (await db.query('SELECT 1 FROM project_members WHERE project_id=$1 AND user_id=$2',
        [where.projectId, where.userId])).length ? { project: { acronym: 'lab' } } : null,
    });
    class Local {}
    Module({ controllers: [ManualReview], providers: [
      { provide: DataSource, useValue: db }, { provide: ProjectAccessService, useValue: access },
    ] })(Local);
    app = await NestFactory.create(Local, { logger: false, abortOnError: false });
    await app.listen(0, '127.0.0.1');
    return await run({ apiUrl: await app.getUrl(), token: jwt.sign({ sub: actor }, secret, { expiresIn: '15m' }),
      actor, taskId, projectId, origin, db });
  } finally {
    for (const key of Object.keys(config)) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
    if (app) await app.close();
    if (db) await db.destroy();
    if (started) pg('pg_ctl', ['-m', 'fast', '-w', 'stop']);
    if (path.dirname(dir) === path.resolve(os.tmpdir()) && path.basename(dir).startsWith('arc-manual-review-'))
      fs.rmSync(dir, { recursive: true, force: true });
  }
}
module.exports = { withManualReview };

if (require.main === module) void withManualReview(async ({ apiUrl, token, taskId, db }) => {
  const url = apiUrl + '/qa-runs/manual-review/' + taskId;
  const headers = { authorization: 'Bearer ' + token, 'content-type': 'application/json' };
  const post = (body, suffix = '') => fetch(url + suffix, { headers, method: 'POST', body: JSON.stringify(body) });
  assert.equal((await fetch(url)).status, 401);
  const { version, revision, ready } = await (await fetch(url, { headers })).json();
  assert.equal(ready, true);
  assert.equal((await post({ version, revision: 'stale' })).status, 409);
  const { launchId } = await (await post({ version, revision })).json();
  assert.ok(launchId);
  const body = { version, launchId, result: 'pass', results: { priority: 'pass', discovery: 'pass' } };
  assert.equal((await post(body, '/answer')).status, 400);
  body.exercise = ['lia', 'Unread signal', 'found', ''];
  const receipt = await (await post(body, '/answer')).json();
  assert.ok(receipt.receiptId);
  assert.equal((await post(body, '/answer')).status, 409);
  const saved = await (await fetch(url, { headers })).json();
  assert.equal(saved.ready, false);
  assert.equal(saved.receiptId, receipt.receiptId);
  await db.query("UPDATE tasks SET test_description='changed'");
  const blocked = await (await fetch(url, { headers })).json();
  assert.equal(blocked.ready, false);
  assert.equal(blocked.taskId, taskId);
  assert.equal((await post(body, '/answer')).status, 409);
  await db.query('DELETE FROM project_members');
  assert.equal((await fetch(url, { headers })).status, 403);
});
