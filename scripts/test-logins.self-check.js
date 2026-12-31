const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { DataSource } = require('typeorm');
const { withCluster } = require('./pg-cluster');
const { entities } = require('../dist/database/database.config');
const { ProjectQaProfiles1753400000000 } = require('../dist/migrations/1753400000000-ProjectQaProfiles');
const { UserActivity1752100000000 } = require('../dist/migrations/1752100000000-UserActivity');
const { TestLogins1790902147000 } = require('../dist/migrations/1790902147000-TestLogins');
const { LiveErrors1790902156000 } = require('../dist/migrations/1790902156000-LiveErrors');
const { ProjectQaProfile } = require('../dist/qa-info/project-qa-profile.entity');
const { TestLogin } = require('../dist/qa-info/test-login.entity');
const { QaInfoService } = require('../dist/qa-info/qa-info.service');
const { TestLoginsService } = require('../dist/qa-info/test-logins.service');
const { UserActivity } = require('../dist/user-activity/user-activity.entity');
const { UserActivityService } = require('../dist/user-activity/user-activity.service');

const code = value => error => error.appCode === value;

withCluster(async options => {
  const db = new DataSource({ ...options, entities });
  await db.initialize();
  try {
    const org = randomUUID(), project = randomUUID(), user = randomUUID();
    await db.query(`
      CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
      CREATE TABLE users(id uuid PRIMARY KEY);
      CREATE TABLE organizations(id uuid PRIMARY KEY);
      CREATE TABLE projects(id uuid PRIMARY KEY);
      CREATE TABLE tasks(id uuid PRIMARY KEY);
      INSERT INTO users VALUES ('${user}');
      INSERT INTO organizations VALUES ('${org}');
      INSERT INTO projects VALUES ('${project}');
    `);
    const runner = db.createQueryRunner();
    for (const Migration of [UserActivity1752100000000, ProjectQaProfiles1753400000000, TestLogins1790902147000, LiveErrors1790902156000]) {
      await new Migration().up(runner);
    }
    await runner.release();

    const projects = { findOne: async id => assert.equal(id, user, 'access denied') };
    const activity = new UserActivityService(db.getRepository(UserActivity));
    const logins = new TestLoginsService(
      db.getRepository(TestLogin), db.getRepository(ProjectQaProfile), projects, activity);
    const info = new QaInfoService(db.getRepository(ProjectQaProfile), projects, logins);
    const staging = { name: 'Staging', url: 'https://staging.test', kind: 'test' };
    const production = { name: 'Production', url: 'https://live.test' };
    await info.upsert(user, org, project, { environments: [staging, production] });

    const password = 'fictional-Pass-9271';
    const draft = { environment: 'Staging', label: 'Member', username: 'member@example.com', password };
    delete process.env.TEST_LOGIN_KEY;
    await assert.rejects(logins.save(user, org, project, draft), code('ERR-ARC-QA-06'));
    process.env.TEST_LOGIN_KEY = randomBytes(32).toString('base64');
    await assert.rejects(
      logins.save(user, org, project, { ...draft, environment: 'Production' }), code('ERR-ARC-QA-07'));
    await assert.rejects(
      logins.save(user, org, project, { ...draft, environment: 'Nowhere' }), code('ERR-ARC-QA-07'));
    await assert.rejects(
      logins.save(user, org, project, { ...draft, password: '' }), code('ERR-ARC-QA-08'));
    await assert.rejects(logins.save(randomUUID(), org, project, draft), /access denied/);

    const saved = await logins.save(user, org, project, draft);
    assert.deepEqual(Object.keys(saved).sort(), ['environment', 'hasPassword', 'id', 'label', 'username']);
    await logins.save(user, org, project, { ...draft, username: 'other@example.com', password: '' });
    const listed = await info.get(user, org, project);
    assert.deepEqual(listed.logins, [{ ...saved, username: 'other@example.com' }]);
    assert.deepEqual(listed.environments.map(e => e.kind), ['test', 'live']);
    assert.ok(!JSON.stringify(listed).includes(password));
    assert.equal(await db.getRepository(UserActivity).count(), 0);

    await assert.rejects(logins.read(randomUUID(), org, project, saved.id, 'agent'), /access denied/);
    await assert.rejects(logins.read(user, org, project, 'nope', 'agent'), code('ERR-ARC-QA-09'));
    assert.deepEqual(await logins.read(user, org, project, saved.id, `agent ${password}`),
      { username: 'other@example.com', password, url: staging.url });
    const rows = await db.getRepository(UserActivity).find();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].actorUserId, user);
    assert.equal(rows[0].entityId, saved.id);
    assert.match(rows[0].summary, /Member.*Staging.*agent \[removed\]/);
    assert.ok(!JSON.stringify(rows).includes(password));
    assert.ok(!JSON.stringify(await db.query('SELECT * FROM project_test_logins')).includes(password));

    // No activity row, no password.
    const persist = activity.persist;
    activity.persist = async () => { throw new Error('activity down'); };
    await assert.rejects(logins.read(user, org, project, saved.id, 'agent'), /activity down/);
    activity.persist = persist;

    // A writer that does not know `kind` keeps it, and the password with it.
    await info.upsert(user, org, project, {
      environments: [{ name: 'Staging', url: staging.url }, production],
    });
    assert.equal((await info.get(user, org, project)).logins.length, 1);
    const marked = await info.upsert(user, org, project, {
      environments: [{ ...staging, kind: 'live' }, production],
    });
    assert.deepEqual(marked.logins, []);

    await info.upsert(user, org, project, { environments: [staging] });
    const again = await logins.save(user, org, project, draft);
    // A removed address leaves the login saved but unreadable.
    await info.upsert(user, org, project, { environments: [] });
    await assert.rejects(logins.read(user, org, project, again.id, 'agent'), code('ERR-ARC-QA-07'));
    await logins.remove(user, org, project, again.id);
    assert.equal(await db.getRepository(TestLogin).count(), 0);
    console.log('test-logins service ok');
  } finally {
    await db.destroy();
  }
}).catch(error => {
  console.error(error);
  process.exit(1);
});
