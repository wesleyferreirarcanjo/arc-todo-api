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
if (require.main === module) process.env.ARC_QA_VERIFICATION = 'on';
const { getDatabaseConfig } = require('../dist/database/database.config');
const { ManualReview, checklist } = require('../dist/qa-runs/manual-review');
const { ProjectAccessService } = require('../dist/projects/project-access.service');
const { MinioStorageService } = require('../dist/storage/minio-storage.service');
const { TaskEvidenceController } = require('../dist/tasks/task-evidence.controller');
const { TaskEvidenceService } = require('../dist/tasks/task-evidence.service');
const { TasksService } = require('../dist/tasks/tasks.service');
const { ConfigService } = require('@nestjs/config');
const { ManualReview1790902143000 } = require('../dist/migrations/1790902143000-ManualReview');

async function withManualReview(run, origin = 'https://review.example.org') {
  const actor = randomUUID(), taskId = randomUUID(), projectId = randomUUID();
  const orgId = randomUUID(), objects = new Map();
  const config = { ARC_REVIEW_TASK_IDS: '', ARC_REVIEW_TASK_ID: taskId, ARC_REVIEW_PROJECT_ID: projectId,
    ARC_REVIEW_USER_ID: actor, ARC_REVIEW_ORIGIN: origin, ARC_REVIEW_BUILD: 'postinfinito-inbox-v1' };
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
      password, database: 'postgres', extra: { options: '-c timezone=America/Sao_Paulo' },
      entities: getDatabaseConfig(new ConfigService()).entities }).initialize();
    assert.equal((await db.query('SHOW TIME ZONE'))[0].TimeZone, 'America/Sao_Paulo');
    await db.query(`CREATE TABLE users(id uuid PRIMARY KEY, is_admin boolean DEFAULT false);
      CREATE TABLE projects(id uuid PRIMARY KEY, organization_id uuid, acronym text DEFAULT 'lab', verification_policy jsonb);
      CREATE TABLE verification_plans(task_id uuid, project_id uuid);
      CREATE TABLE project_members(project_id uuid, user_id uuid);
      CREATE TABLE task_evidence(id uuid PRIMARY KEY, task_id uuid, bucket text, object_key text, original_filename text,
        mime_type text, size_bytes bigint, uploaded_by_id uuid, checklist_item_id text);
      CREATE TABLE tasks(id uuid PRIMARY KEY, project_id uuid, title text, task_number int, test_description text, metadata jsonb DEFAULT '{}',
        status text DEFAULT 'qa_test', qa_checklist_state jsonb DEFAULT '{}', updated_at timestamp NOT NULL DEFAULT now(),
        parent_task_id uuid REFERENCES tasks(id), archived_in_cycle_id uuid, is_bug boolean DEFAULT false)`);
    await db.query('INSERT INTO users VALUES ($1)', [actor]);
    await db.query('INSERT INTO projects VALUES ($1,$2)', [projectId, orgId]);
    await db.query('INSERT INTO project_members VALUES ($1,$2)', [projectId, actor]);
    await db.query("INSERT INTO tasks(id,project_id,title,task_number,test_description) VALUES ($1,$2,'Fictional inbox',1,$3)",
      [taskId, projectId, checklist]);
    await new ManualReview1790902143000().up(db);
    Object.assign(process.env, config);
    passport.use('jwt', new Strategy({ jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(), secretOrKey: secret },
      (payload, done) => done(null, { id: payload.sub })));
    const access = new ProjectAccessService({ findOne: async () => ({ isAdmin: false }) }, {
      findOne: async ({ where }) => (await db.query('SELECT 1 FROM project_members WHERE project_id=$1 AND user_id=$2',
        [where.projectId, where.userId])).length ? { project: { name: 'Review lab', acronym: 'lab', organizationId: orgId } } : null,
    });
    const storage = {
      getMaxUploadBytes: () => 20 * 1024 * 1024,
      withR2Space: (_size, write) => db.transaction(tx => write('temporary', tx)),
      putObject: async (key, bytes) => objects.set(key, bytes),
      deleteObject: async key => objects.delete(key),
      getObjectStream: async key => ({ stream: require('node:stream').Readable.from(objects.get(key)),
        stat: { size: objects.get(key).length } }),
    };
    const events = [];
    const tasks = new TasksService({ findOne: async ({ where }) => (await db.query(
      'SELECT id,title,status,metadata,project_id AS "projectId",parent_task_id AS "parentTaskId" FROM tasks WHERE id=$1 AND project_id=$2',
      [where.id, where.projectId]))[0] }, {}, {}, { findOne: async (user, org, project) => {
      if (org !== orgId || project !== projectId) throw new (require('@nestjs/common').ForbiddenException)();
      return access.assertProjectAccess(user, project);
    } }, access, db, storage, { record: () => events.push('activity') }, { notifyUser: () => events.push('notice') },
    { emitTaskIfQueued: () => events.push('queue-event') }, { removeTaskFromAllQueues: async () => events.push('queue') },
    {}, {}, {});
    tasks.findOne = (...args) => tasks.findTaskEntity(...args);
    tasks.enrichTaskResponses = async rows => rows.map(row => ({ ...row, displayId: '#lab-1' }));
    tasks.completeAllSubtasks = () => assert.fail('Review completion must never cascade');
    const evidence = new TaskEvidenceService({ findOne: async ({ where }) => (await db.query(
      'SELECT object_key AS "objectKey", bucket, original_filename AS "originalFilename", mime_type AS "mimeType" FROM task_evidence WHERE id=$1 AND task_id=$2',
      [where.id, where.taskId]))[0] }, tasks, storage);
    class Local {}
    Module({ controllers: [ManualReview, TaskEvidenceController], providers: [
      { provide: MinioStorageService, useValue: storage }, { provide: TaskEvidenceService, useValue: evidence },
      { provide: TasksService, useValue: tasks }, { provide: ConfigService, useValue: { get: () => secret } },
      { provide: DataSource, useValue: db }, { provide: ProjectAccessService, useValue: access },
    ] })(Local);
    app = await NestFactory.create(Local, { logger: false, abortOnError: false });
    await app.listen(0, '127.0.0.1');
    return await run({ apiUrl: await app.getUrl(), token: jwt.sign({ sub: actor }, secret, { expiresIn: '15m' }),
      actor, taskId, projectId, origin, db, objects, orgId, storage, events });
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

if (require.main === module) void withManualReview(async ({ apiUrl, token, taskId, projectId, actor, db, objects, storage, events }) => {
  const url = apiUrl + '/qa-runs/manual-review/' + taskId;
  const headers = { authorization: 'Bearer ' + token, 'content-type': 'application/json' };
  const post = (body, suffix = '') => fetch(url + suffix, { headers, method: 'POST', body: JSON.stringify(body) });
  assert.equal((await fetch(url)).status, 401);
  const { version, revision, ready, appBuild, appUrl, steps } = await (await fetch(url, { headers })).json();
  assert.equal(appBuild, 'postinfinito-inbox-v1');
  assert.equal(appUrl, 'https://review.example.org/extension/review-app/index.html');
  assert.ok(steps.every(step => step.preparation && step.humanDecision && step.acceptanceCriteria));
  assert.equal(ready, true);
  assert.equal((await post({ version, revision: 'stale' })).status, 409);
  const { launchId } = await (await post({ version, revision })).json();
  assert.ok(launchId);
  const body = { version, launchId, result: 'pass', results: { priority: 'pass', discovery: 'pass' } };
  assert.equal((await post(body, '/answer')).status, 400);
  body.exercise = ['priority-visible', 'discovery-visible'];
  const receipt = await (await post(body, '/answer')).json();
  assert.ok(receipt.receiptId);
  assert.equal((await post(body, '/answer')).status, 409);
  const saved = await (await fetch(url, { headers })).json();
  assert.equal(saved.ready, false);
  assert.equal(saved.receiptId, receipt.receiptId);
  assert.equal(saved.status, 'approved');
  assert.equal(saved.canComplete, true);
  const complete = { version, receiptId: receipt.receiptId };
  assert.equal((await post({ ...complete, receiptId: randomUUID() }, '/complete')).status, 409);
  await db.query("UPDATE tasks SET updated_at=updated_at+interval '1 second'");
  const next = await (await fetch(url, { headers })).json();
  assert.equal((await post(complete, '/complete')).status, 409);
  const launch = await (await post({ version: next.version, revision })).json();
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  const attach = (answer, bytes = png) => {
    const form = new FormData();
    form.append('answer', JSON.stringify(answer));
    form.append('evidence', new Blob([bytes], { type: 'image/png' }), 'ignored.png');
    return fetch(url + '/answer', { method: 'POST', headers: { authorization: headers.authorization }, body: form });
  };
  const reject = { ...body, version: next.version, launchId: launch.launchId, evidenceStep: 'priority',
    result: 'fail', results: { priority: 'fail', discovery: 'pass' },
    errors: [{ step: 'discovery', kind: 'network', count: 2 }] };
  assert.equal((await attach({ ...reject, launchId })).status, 409);
  assert.equal((await attach({ ...reject, result: 'pass', results: body.results })).status, 400);
  assert.equal((await attach({ ...reject, evidenceStep: 'discovery' })).status, 400);
  assert.equal((await attach({ ...reject, evidenceId: randomUUID() })).status, 400);
  assert.equal((await attach(reject, Buffer.from('invalid'))).status, 400);
  const put = storage.putObject;
  storage.putObject = async () => { throw new Error('Storage unavailable'); };
  assert.equal((await attach(reject)).status, 500);
  storage.putObject = put;
  assert.equal((await db.query('SELECT id FROM task_evidence')).length, 0);
  assert.equal(objects.size, 0);
  const failed = await (await attach(reject)).json();
  assert.ok(failed.evidenceId && failed.receiptId);
  assert.equal(failed.errorCount, 2);
  assert.equal(objects.size, 1);
  assert.equal((await attach(reject)).status, 409);
  const download = apiUrl + failed.evidencePath;
  assert.equal((await fetch(download)).status, 401);
  assert.deepEqual(Buffer.from(await (await fetch(download, { headers })).arrayBuffer()), png);
  const replay = await (await fetch(url, { headers })).json();
  assert.equal(replay.evidenceId, failed.evidenceId);
  assert.equal(replay.errorCount, 2);
  assert.equal(replay.status, 'needs-attention');
  assert.equal((await post({ version: next.version, receiptId: failed.receiptId }, '/complete')).status, 409);
  await db.query("UPDATE tasks SET updated_at=updated_at+interval '1 second'");
  const latest = await (await fetch(url, { headers })).json();
  const current = await (await post({ version: latest.version, revision })).json();
  const plain = { ...reject, version: latest.version, launchId: current.launchId };
  delete plain.evidenceStep;
  const declined = await (await post(plain, '/answer')).json();
  assert.ok(declined.receiptId && !declined.evidenceId);
  assert.equal(declined.errorCount, 2);
  assert.equal(objects.size, 1);
  await db.query("UPDATE tasks SET test_description='changed'");
  const blocked = await (await fetch(url, { headers })).json();
  assert.equal(blocked.ready, false);
  assert.equal(blocked.taskId, taskId);
  assert.equal((await post(body, '/answer')).status, 409);
  const workflow = { workflowId: 'fictional-inbox', revision,
    steps: steps.map(({ target, expected, ...fields }) => fields) };
  const setPlan = plan => db.query('UPDATE tasks SET metadata=$1', [JSON.stringify({ reviewWorkflow: plan })]);
  await setPlan(workflow);
  const mapped = await (await fetch(url, { headers })).json();
  assert.equal(mapped.ready, true);
  assert.equal(mapped.steps[0].humanDecision, steps[0].humanDecision);
  workflow.steps[0].humanDecision = 'Has the cue changed?';
  await setPlan(workflow);
  assert.equal((await post({ version: mapped.version, revision })).status, 409);
  await setPlan({ ...workflow, url: 'https://example.org' });
  assert.equal((await (await fetch(url, { headers })).json()).ready, false);
  const second = randomUUID(), child = randomUUID();
  const list = async () => (await (await fetch(apiUrl + '/qa-runs/manual-review', { headers })).json()).items;
  await db.query('INSERT INTO tasks(id,project_id,title,task_number,test_description) VALUES ($1,$2,$3,2,$4)',
    [second, projectId, 'Review two', checklist]);
  assert.equal((await list()).length, 1);
  process.env.ARC_REVIEW_TASK_IDS = taskId + ',invalid';
  assert.equal((await list()).length, 0);
  process.env.ARC_REVIEW_TASK_IDS = [taskId, second, second].join(',');
  const rows = await list();
  assert.deepEqual(rows.map(item => item.status), ['needs-attention', 'ready']);
  const send = (payload, suffix = '') => fetch(apiUrl + '/qa-runs/manual-review/' + second + suffix,
    { headers, method: 'POST', body: JSON.stringify(payload) });
  const start = await (await send({ version: rows[1].version, revision })).json();
  const approval = await (await send({ ...body, version: start.version, launchId: start.launchId,
    errors: [{ step: 'priority', kind: 'runtime', count: 1 }] }, '/answer')).json();
  const finish = () => send({ version: start.version, receiptId: approval.receiptId }, '/complete');
  await db.query('INSERT INTO tasks(id,project_id,parent_task_id) VALUES($1,$2,$3)', [child, projectId, second]);
  assert.equal((await list())[1].reasonCode, 'open-subtasks');
  assert.equal((await finish()).status, 409);
  assert.equal((await db.query('SELECT status FROM tasks WHERE id=$1', [child]))[0].status, 'qa_test');
  await db.query("UPDATE tasks SET status='done' WHERE id=$1", [child]);
  await db.query("UPDATE projects SET verification_policy=$1", [{ mode: 'automated', stopped: false }]);
  await db.query('INSERT INTO verification_plans VALUES ($1,$2)', [second, projectId]);
  assert.equal((await list())[1].reasonCode, 'completion-guard');
  assert.equal((await finish()).status, 409);
  await db.query('UPDATE projects SET verification_policy=NULL');
  await db.query('DELETE FROM project_members');
  assert.equal((await finish()).status, 403);
  await db.query('INSERT INTO project_members VALUES ($1,$2)', [projectId, actor]);
  const results = await Promise.all([finish(), finish()]);
  assert.deepEqual(results.map(response => response.status).sort(), [201, 409]);
  const done = (await list())[1];
  assert.equal(done.completed, true);
  assert.equal(done.canComplete, false);
  assert.equal(done.receiptId, approval.receiptId);
  assert.equal(done.errorCount, 1);
  assert.deepEqual(events, ['queue', 'activity', 'notice', 'queue-event']);
  await db.query('DELETE FROM project_members');
  assert.equal((await fetch(url, { headers })).status, 403);
  assert.equal((await fetch(download, { headers })).status, 403);
});
