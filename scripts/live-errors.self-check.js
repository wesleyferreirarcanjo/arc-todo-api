// Errors of a fake Observer becoming bug goals, against a real database.
const assert = require('node:assert/strict');
const { DataSource } = require('typeorm');
const { withCluster } = require('./pg-cluster');
const { entities } = require('../dist/database/database.config');
const { GoalsEventsService } = require('../dist/goals/goals-events.service');
const { GoalsService } = require('../dist/goals/goals.service');
const { LiveErrorsScheduler } = require('../dist/goals/live-errors.scheduler');
const { LiveErrors1790902156000 } = require('../dist/migrations/1790902156000-LiveErrors');
const { ProjectAccessService } = require('../dist/projects/project-access.service');
const { ProjectsService } = require('../dist/projects/projects.service');
const { QaInfoService } = require('../dist/qa-info/qa-info.service');
const { TasksService } = require('../dist/tasks/tasks.service');

withCluster(async (options) => {
  const db = await new DataSource({ ...options, entities, synchronize: true }).initialize();
  try {
    // The real migration creates the table and finds the columns synchronize made.
    const runner = db.createQueryRunner();
    await new LiveErrors1790902156000().up(runner);
    await runner.release();

    const repo = (name) => db.getRepository(name);
    const org = await repo('Organization').save({ name: 'Org', slug: 'org' });
    const user = await repo('User').save({ username: 'wes', passwordHash: 'x' });
    const project = await repo('Project').save({ organizationId: org.id, name: 'Shop', acronym: 'sh', nextTaskNumber: 1 });
    await repo('ProjectMember').save({ userId: user.id, projectId: project.id });

    const access = new ProjectAccessService(repo('User'), repo('ProjectMember'), repo('Project'), repo('Organization'));
    const projects = new ProjectsService(repo('Project'), access, db, {});
    const quiet = { record() {}, async notifyUser() {}, async emitTaskIfQueued() {}, async removeTaskFromAllQueues() {} };
    const tasks = new TasksService(repo('Task'), repo('TaskHistoryEntry'), repo('TaskEvidence'),
      projects, access, db, {}, quiet, quiet, quiet, quiet, { attach: async () => {} }, { get: () => undefined });
    const events = new GoalsEventsService();
    const sent = [];
    events.events$.subscribe((event) => sent.push(event.goalId));
    const goals = new GoalsService(db, projects, access, tasks, quiet, quiet, events);

    // The fake Observer pages like the real one: newest first, ten lines a page.
    let log = [];
    let down = false;
    let asked = 0;
    let nextId = 0;
    const say = (at, message, app = 'shop-api') => log.push({ ts: new Date(at).toISOString(), lineId: String(++nextId), app, message });
    const observer = {
      async search(q) {
        asked += 1;
        if (down) throw new Error('The log service is unavailable');
        const lines = log
          .map((line) => ({ ...line, ms: Date.parse(line.ts) }))
          .filter((l) => l.app === q.app && l.ms >= +q.fromMs && l.ms <= +q.toMs)
          .filter((l) => !q.beforeMs || l.ms < +q.beforeMs || (l.ms === +q.beforeMs && +l.lineId < +q.beforeId))
          .sort((a, b) => b.ms - a.ms || b.lineId - a.lineId);
        return { lines: lines.slice(0, 10), hasMore: lines.length > 10 };
      },
    };
    const scheduler = () => new LiveErrorsScheduler(db, observer, goals, events);
    const warnings = [];
    const tick = async (at, one = scheduler()) => {
      one.logger.warn = (text) => warnings.push(text);
      one.logger.error = (text, error) => assert.fail(`${text}: ${error?.stack}`);
      await one.tick(at);
    };

    const qa = new QaInfoService(repo('ProjectQaProfile'), projects, { list: async () => [], dropLive: async () => {} });
    const scope = [user.id, org.id, project.id];
    const address = { name: 'Live', url: 'https://shop.example.com', kind: 'live', observerApp: 'shop-api' };
    const minute = 60_000;
    const start = Date.now();
    const boom = 'ERROR [OrdersService] Cannot read properties of undefined (reading \'total\')';
    const bugs = () => repo('Task').find({ where: { isBug: true }, order: { taskNumber: 'ASC' } });

    // Off by default: nothing is asked.
    assert.equal((await qa.upsert(...scope, { environments: [address] })).liveErrors, false);
    say(start - 10 * minute, boom);
    await tick(start);
    assert.equal(asked, 0);

    // The same error three times gives one bug, also with two API copies ticking at once.
    assert.equal((await qa.upsert(...scope, { liveErrors: true })).liveErrors, true);
    assert.equal((await qa.upsert(...scope, { notes: 'kept' })).liveErrors, true);
    say(start - 9 * minute, boom);
    await tick(start);
    assert.equal((await bugs()).length, 0, 'twice is not enough');
    say(start + minute, boom);
    say(start + minute, 'GET /health 503 error');
    say(start + minute, '    at OrdersService.total (/app/dist/orders.js:4:1) error');
    await Promise.all([tick(start + 5 * minute), tick(start + 5 * minute)]);
    let [bug, ...rest] = await bugs();
    assert.equal(rest.length, 0);
    assert.deepEqual(
      [bug.title, bug.addedBy, bug.goalPlace, bug.goalStage, bug.goalSuggestion],
      ['Server error: [OrdersService] Cannot read properties of undefined (reading …)', 'ai', 'new', 'backlog', null],
    );
    assert.match(bug.goalObjective, /^Where: Live \(shop\.example\.com\)\nThe server said: .*\nSeen 3 times\. Last seen /);
    assert.ok(sent.includes(bug.id), 'the live stream hears of it');

    // 200 more in an hour stay one bug; a restart counts no line twice.
    for (let i = 0; i < 200; i += 1) say(start + 6 * minute + i, boom);
    await tick(start + 10 * minute);
    await tick(start + 15 * minute);
    await tick(start + 15 * minute, scheduler());
    [bug, ...rest] = await bugs();
    assert.equal(rest.length, 0);
    assert.match(bug.goalObjective, /Seen 203 times\./);
    const [{ count }] = await db.query('SELECT count FROM live_error_groups WHERE task_id=$1', [bug.id]);
    assert.equal(count, 203);

    // An Observer that does not answer is one line in the log, and nothing is lost.
    say(start + 16 * minute, 'INFO:     10.0.0.1:1 - "POST /orders/55/pay HTTP/1.1" 500 Internal Server Error');
    down = true;
    await tick(start + 20 * minute);
    assert.equal(warnings.length, 1);
    down = false;
    await tick(start + 25 * minute);
    const paid = (await bugs())[1];
    assert.equal(paid.title, 'Sending data to /orders/:id/pay fails: Internal Server Error');
    assert.equal(paid.goalSuggestion.place, 'next');

    // Done and seen again: it opens again, with a note, even when archived.
    await goals.save(...scope, [{ id: bug.id, stage: 'done' }]);
    await repo('Task').update(bug.id, { archivedInCycleId: paid.id });
    // Lines written before it was marked done are not a return.
    await db.query('UPDATE tasks SET updated_at = $2::timestamptz WHERE id=$1', [bug.id, new Date(start + 26 * minute)]);
    say(start + 24 * minute, boom);
    await tick(start + 27 * minute);
    assert.equal((await repo('Task').findOneByOrFail({ id: bug.id })).goalStage, 'done');
    say(start + 30 * minute, boom);
    await tick(start + 35 * minute);
    bug = await repo('Task').findOneByOrFail({ id: bug.id });
    assert.deepEqual([bug.goalStage, bug.status, bug.goalPlace, bug.archivedInCycleId], ['backlog', 'todo', 'new', null]);
    assert.equal((await repo('GoalNote').findOneByOrFail({ taskId: bug.id })).body.text, 'Came back');

    // Dropped by the person: counted, never raised again.
    await goals.save(...scope, [{ id: bug.id, place: 'dropped', stage: 'done' }]);
    say(start + 36 * minute, boom);
    await tick(start + 40 * minute);
    assert.equal((await repo('Task').findOneByOrFail({ id: bug.id })).goalStage, 'done');

    // At most five new bugs an hour; the rest share one.
    for (const word of ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf']) {
      for (let i = 0; i < 3; i += 1) say(start + 41 * minute, `${word} failed to load`);
    }
    await tick(start + 45 * minute);
    let all = await bugs();
    assert.equal(all.length, 6, 'two before, three more, and the shared one');
    assert.equal(all[5].title, 'Many different errors at once');
    assert.match(all[5].goalObjective, /alpha failed/);
    assert.match(all[5].goalObjective, /Seen 12 times\./);
    for (let i = 0; i < 3; i += 1) say(start + 46 * minute, 'hotel failed to load');
    await tick(start + 50 * minute);
    all = await bugs();
    assert.equal(all.length, 6);
    assert.match(all[5].goalObjective, /Seen 15 times\./);

    // Turned off, the reading point is forgotten.
    await qa.upsert(...scope, { liveErrors: false });
    const [row] = await db.query('SELECT live_errors_read_to AS at FROM project_qa_profiles');
    assert.equal(row.at, null);
    console.log('live errors bugs: ok');
  } finally {
    await db.destroy();
  }
}).catch((error) => { console.error(error); process.exitCode = 1; });
