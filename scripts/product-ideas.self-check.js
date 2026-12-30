// Only a disposable loopback cluster. No environment database or enrolled inventory.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { DataSource } = require('typeorm');
const { withCluster } = require('./pg-cluster');
const { entities } = require('../dist/database/database.config');
const { ProductIdeas } = require('../dist/tasks/product-ideas');
const { VerificationPolicy } = require('../dist/qa-runs/verification-policy');
const { ProductIdeas1790902139000 } = require('../dist/migrations/1790902139000-ProductIdeas');
const { Edition } = require('../dist/generation/documentation.entity');

withCluster(async config => {
  const db = await new DataSource({ ...config, entities }).initialize();
  try {
    const project = randomUUID(), org = randomUUID(), owner = randomUUID(), other = randomUUID();
    const req = { user: { id: owner } }, peer = { user: { id: other } }, map = 'shop';
    await db.query(`
      CREATE TABLE projects(id uuid PRIMARY KEY, organization_id uuid, acronym text, verification_policy jsonb);
      CREATE TABLE project_members(project_id uuid, user_id uuid);
      CREATE TABLE users(id uuid PRIMARY KEY);
      CREATE TABLE project_products(project_id uuid, map_id text, revision int, PRIMARY KEY(project_id,map_id));
      CREATE TABLE project_product_records(project_id uuid, map_id text, id text, kind text, body jsonb);
      CREATE TABLE documentation_editions(owner_id uuid, project_id uuid, product text, revision int,
        chapters jsonb, originals jsonb, operation text);
      CREATE TABLE outputs(id uuid DEFAULT gen_random_uuid(), destination text);
      CREATE TABLE conversations(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, project_id uuid,
        organization_id uuid, title text, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
      CREATE TABLE conversation_messages(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), conversation_id uuid,
        role text, content text, used_tools text[], created_at timestamptz DEFAULT now());`);
    const migration = new ProductIdeas1790902139000();
    await migration.up(db);
    await db.query("INSERT INTO projects VALUES ($1,$2,'SHP',$3)", [project,org,{ mode: 'assisted', epoch: 1, stopped: false }]);
    await db.query('INSERT INTO users VALUES ($1),($2)', [owner,other]);
    await db.query('INSERT INTO project_members VALUES ($1,$2),($1,$3)', [project,owner,other]);
    await db.query('INSERT INTO project_products VALUES ($1,$2,1)', [project,map]);
    const ref = 'product:cart';
    await db.query("INSERT INTO project_product_records VALUES ($1,$2,'cart','feature',$3)",
      [project,map,{ evidence: 'verified', cases: [{ label: 'Free', outcome: 'No fee', rule_id: 'fees' }] }]);
    await db.manager.insert(Edition,{ ownerId: owner, projectId: project, product: map, revision: 2, chapters: [
      { id: 'c', topic: 'journeys', audience: 'buyer', status: 'approved', title: 'Checkout', verifiedAt: 'today',
        sourceRefs: [ref], sources: [ref], assetRefs: [], hashes: { [ref]: 'current' },
        steps: [{ action: 'Buy', result: 'Paid', captureRef: ref, image: 'private' }] }] });
    const output = async (tx, dest) => (await tx.query('INSERT INTO outputs(destination) VALUES ($1) RETURNING id',[dest]))[0];
    const policy = new VerificationPolicy(db, {}, {});
    const api = new ProductIdeas(db, policy, { insertTask: async tx => ({ saved: await output(tx, 'task') }) },
      { createPage: (...args) => output(args[4], 'prototype') }, { resolveRefs: async () => new Map([[ref,'current']]) });
    const id = randomUUID(), input = { id, step: 0, note: 'Show shipping costs', example: 0, evidence: true,
      version: JSON.stringify([owner,org,project,map,1,1,2,'c']) };
    const save = async change => api.save(project,map,req,{ ...input,...change });
    const promote = async (destination, actor = req, confirmed = true) =>
      api.promote(project,map,actor,id,{ destination, confirmed });
    for (const change of [{ note: 'Bearer private' }, { recording: 'private' }, { version: 'stale' },
      { element: 'input:password' }, { conversation: 'private' }]) await assert.rejects(save(change));
    await Promise.all([save(),save()]);
    const rows = await api.list(project,map,req);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].draft.rule,'fees');
    assert(!JSON.stringify(rows).includes('private'));
    assert.deepEqual(await api.list(project,map,peer),[]);
    await assert.rejects(promote('task',peer));
    await assert.rejects(promote('task',req,false));
    assert.deepEqual(await db.query('SELECT * FROM outputs'),[]);
    for (const dest of ['task','prototype','discussion']) {
      const [first, retry] = await Promise.all([promote(dest),promote(dest)]);
      assert(first[dest]);
      assert.deepEqual(first,retry);
    }
    assert.equal((await db.query('SELECT * FROM outputs')).length,2);
    assert.equal((await db.query('SELECT * FROM conversation_messages')).length,1);
    await db.query('UPDATE projects SET verification_policy=NULL');
    await assert.rejects(promote('task'));
    await db.query('DELETE FROM project_members');
    await assert.rejects(api.list(project,map,req));
    await migration.down(db);
  } finally { await db.destroy(); }
}).catch(error => { console.error(error); process.exitCode = 1; });
