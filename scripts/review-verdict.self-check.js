const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { QaRun } = require('../dist/qa-runs/qa-run.entity');
const { QaFinding } = require('../dist/qa-runs/finding.entity');
const { createReviewResponder, currentHandoff } = require('../dist/qa-runs/decisions');
const { ProductIdeas } = require('../dist/tasks/product-ideas');
const { Reporting } = require('../dist/qa-runs/reporting');
const fixture = require('./review-preflight.self-check');

assert.equal(typeof createReviewResponder, 'function');
fixture(async ({ db, setup, launch, env, origin }) => {
  env.grants[0].operations.push('navigate');
  const scope = await launch();
  const { userId, projectId } = scope;
  await db.query(`CREATE TABLE projects(id uuid, organization_id uuid, acronym text);
    CREATE TABLE project_members(project_id uuid, user_id uuid);
    CREATE TABLE project_products(project_id uuid, map_id text, revision int);
    CREATE TABLE product_ideas(project_id uuid, map_id text, owner_id uuid, id uuid PRIMARY KEY, draft jsonb,
      links jsonb DEFAULT '{}', created_at timestamptz DEFAULT now());`);
  await db.query("INSERT INTO projects VALUES ($1,$2,'demo')", [projectId,randomUUID()]);
  await db.query('INSERT INTO project_members VALUES ($1,$2)', [projectId,userId]);
  await db.query("INSERT INTO project_products VALUES ($1,'demo',1)", [projectId]);
  const ideas = new ProductIdeas(db, { reviewEpoch: async () => 1 });
  const live = { resolve: async () => env };
  const read = h => db.manager.findOneByOrFail(QaRun, { id: h.runId });
  async function prepare() {
    const start = await launch();
    const run = await read(start);
    const [b] = run.state.branches;
    const { checkpoint } = b.isolated.review.binding;
    Object.assign(b.isolated.review.binding, { evidence: ['after'], answers: ['confirmed','issue','change'] });
    Object.assign(b, { seq: 1, stepId: checkpoint.stepId, status: 'stopped', reviewStarted: true });
    b.lease.tabId = '17';
    const { expectedState, ...pin } = checkpoint;
    const { intent, ...ids } = start;
    const h = b.reviewHandoff = { ...pin, ...ids, token: randomUUID(), checkpointBranchId: pin.branchId,
      seq: 1, tabId: '17', href: origin + '/inbox', expiresAt: b.lease.until, stateRef: expectedState };
    await db.manager.save(run);
    return h;
  }
  const ref = randomUUID();
  const respond = (h, extra) => createReviewResponder(db, live, {
    projectId, userId, runId: h.runId, ideas, map: 'demo',
    authorize: async () => ({ expiresAt: h.expiresAt, elements: ['button:1'], evidence: { after: ref } }), ...extra,
  });
  const h = await prepare();
  const issue = { result: 'issue', assisted: false, note: 'Wrong order', element: 'button:1', evidence: { after: ref } };
  const send = respond(h);
  const restricted = await read(h);
  restricted.state.evidencePolicy = { mode: 'off' };
  await db.manager.save(restricted);
  await assert.rejects(send(h, issue));
  delete restricted.state.evidencePolicy;
  await db.manager.save(restricted);
  await assert.rejects(respond(h, { userId: randomUUID() })(h, issue));
  await assert.rejects(respond(h, { authorize: async () => ({ expiresAt: 1 }) })(h, issue));
  for (const delta of [{ seq: 2 }, { stateRef: 'wrong' }, { build: 'wrong' }, { fingerprint: 'old' }])
    await assert.rejects(send({ ...h, ...delta }, issue));
  for (const delta of [{ note: 'token=unsafe' }, { note: '' }, { element: 'button:2' },
    { evidence: { after: randomUUID() } }, { audio: 'raw' }, { result: 'bogus' }])
    await assert.rejects(send(h, { ...issue, ...delta }));
  const build = env.deployedBuild;
  env.deployedBuild = 'new';
  await assert.rejects(send(h, issue));
  env.deployedBuild = build;
  await send(h, { result: 'help', assisted: true });
  const [a,b] = await Promise.all([send(h, issue),send(h, issue)]);
  assert.deepEqual(a,b);
  assert.equal(a.assisted,true);
  assert.equal(a.disposition,'rejected');
  assert.equal(await db.manager.count(QaFinding),1);
  assert.equal((await db.manager.findOneByOrFail(QaFinding,{ findingId:a.followUp })).status,'deferred');
  const run = await read(h);
  assert.equal(currentHandoff(run,h.token,userId),null);
  assert.deepEqual(run.state.branches[0].attempts,[{ action:'reset' }]);
  const reporting = new Reporting(db, { assertProjectAccess: async () => ({}) }, {}, {
    list: async () => [],
  }, { get: async () => { throw Error('upload unavailable'); } });
  const route = () => reporting.routeFinding(projectId,userId,h.runId,a.followUp,{ decision:'report',destinationProjectId: projectId });
  assert.equal((await route()).status,'deferred');
  assert.equal((await route()).status,'deferred');
  assert.equal(await db.manager.count(QaFinding),1);
  const yes = { result:'confirmed', assisted:false };
  await assert.rejects(send(h,yes));
  const ok = await prepare();
  const approved = await respond(ok, { authorize: async () => ({ expiresAt: ok.expiresAt }) })(ok,yes);
  assert.deepEqual(await respond(ok)(ok,yes),approved);
  assert.equal(approved.disposition,'approved');
  assert.ok(approved.blockers.includes('missing-evidence'));
  const proven = await prepare();
  const complete = await respond(proven, { authorize: async () => ({
    expiresAt: proven.expiresAt, evidence: { before: randomUUID(), after: ref }, machineBlockers: [],
  }) })(proven, yes);
  assert.deepEqual(complete.blockers, []);
  await setup.prepareReview({ ...proven, intent: 'cancel' });
  const closed = await read(proven);
  assert.equal(closed.active, false);
  assert.equal(closed.state.branches[0].reviewHandoff, undefined);
  assert.deepEqual(await respond(proven)(proven, yes), complete);
  assert.deepEqual(complete.evidence, { after: ref });
  assert.equal(complete.response.evidence, undefined);
  assert.deepEqual(closed.state.branches[0].reviewReceipt.evidence, { after: ref });
  await assert.rejects(respond(proven)(proven, issue));
  await assert.rejects(respond(proven, { userId: randomUUID() })(proven, yes));
  for (const delta of [{ seq: 2 }, { token: randomUUID() }, { build: 'new' }])
    await assert.rejects(respond(proven)({ ...proven, ...delta }, yes));
  env.deployedBuild = 'new';
  await assert.rejects(respond(proven)(proven, yes));
  env.deployedBuild = build;
  assert.deepEqual(await read(proven), closed);
  const idea = await prepare();
  const suggestion = { result:'change', note:'Sort by sender', assisted:false };
  await assert.rejects(respond(idea, { map: 'missing' })(idea,suggestion));
  assert.equal((await read(idea)).state.branches[0].reviewReceipt,undefined);
  const receipt = await respond(idea)(idea,suggestion);
  assert.deepEqual(await respond(idea)(idea,suggestion),receipt);
  assert.equal(receipt.disposition,'suggested');
  assert.ok(receipt.blockers.includes('human-review'));
  const drafts = await ideas.list(projectId,'demo',{ user:{ id:userId } });
  assert.equal(drafts.length,1);
  assert.equal(drafts[0].draft.note,suggestion.note);
  assert.equal(await db.manager.count(QaFinding),1);
  assert.equal((await read(idea)).state.branches[0].status,'stopped');
}).catch(error => { console.error(error); process.exitCode = 1; });
