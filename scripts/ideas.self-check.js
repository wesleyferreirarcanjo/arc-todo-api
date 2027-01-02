// Ideas against a real database: the migration, the routes' service, the talk, access and the live event.
const assert = require('node:assert/strict');
const { randomUUID: uuid } = require('node:crypto');
const { plainToInstance } = require('class-transformer');
const { validate } = require('class-validator');
const { DataSource } = require('typeorm');
const { withCluster } = require('./pg-cluster');
const { entities } = require('../dist/database/database.config');
const { Ideas1790902171000 } = require('../dist/migrations/1790902171000-Ideas');
const { CreateIdeaDto, UpdateIdeaDto, IdeaTurnDto } = require('../dist/ideas/dto/idea.dto');
const { IdeasService } = require('../dist/ideas/ideas.service');
const { GoalsEventsService } = require('../dist/goals/goals-events.service');
const { GoalJobsService } = require('../dist/goals/goal-jobs.service');
const { GoalsService } = require('../dist/goals/goals.service');
const { ProjectAccessService } = require('../dist/projects/project-access.service');
const { ProjectsService } = require('../dist/projects/projects.service');

const choice = {
  id: 'c',
  kind: 'choice',
  question: 'Where?',
  options: [{ id: 'a', label: 'Menu', html: '<p>x</p>' }, { id: 'b', label: 'Bar' }],
};
const flow = { id: 'f', kind: 'flow', nodes: [{ id: 'n', label: 'N', when: { q: ['y'] } }], edges: [] };
const followed = { id: 'q', kind: 'choice', question: 'Which?', options: [{ id: 'y', label: 'Y' }] };
const plain = { id: 't', kind: 'text', text: 'Words' };
const other = { id: 'z', kind: 'choice', question: 'Else?', options: [{ id: 'k', label: 'K' }] };

withCluster(async (options) => {
  const db = await new DataSource({ ...options, entities, synchronize: true }).initialize();
  const runner = db.createQueryRunner();
  try {
    // The idea tables come from the real migration, not from synchronize.
    for (const table of ['project_idea_links', 'project_idea_turns', 'project_ideas']) await db.query(`DROP TABLE ${table}`);
    await db.query('ALTER TABLE project_discussions ADD FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE');
    const migration = new Ideas1790902171000();
    await migration.up(runner);

    const repo = (name) => db.getRepository(name);
    const org = await repo('Organization').save({ name: 'Org', slug: 'org' });
    const user = await repo('User').save({ username: 'wes', passwordHash: 'x' });
    const stranger = await repo('User').save({ username: 'other', passwordHash: 'x' });
    const project = await repo('Project').save({ organizationId: org.id, name: 'Arc', acronym: 'arc', nextTaskNumber: 1, goalsSince: new Date() });
    await repo('ProjectMember').save({ userId: user.id, projectId: project.id });

    const events = new GoalsEventsService();
    const service = new IdeasService(db, events);
    // Read on another connection at the moment of the event: only committed rows show.
    const seen = [];
    events.events$.subscribe((event) =>
      seen.push(db.query('SELECT revision, updated_at FROM project_ideas WHERE id=$1', [event.ideaId]).then((rows) => ({ event, rows }))));

    const person = { id: user.id, username: 'wes', person: true };
    const ai = { ...person, person: false };
    const scope = [org.id, project.id];
    const code = (expected) => (error) => {
      if (!error.getResponse) throw error;
      assert.equal(error.getResponse().code, `ERR-ARC-IDEA-0${expected}`);
      return true;
    };

    // Save and reload, with blocks [] first.
    const made = await service.create(ai, ...scope, {
      title: 'Dark mode', summary: 'At night', points: { for: ['Easy'] }, blocks: [], text: 'I suggest it', agent: 'claude',
      findings: [{ text: 'Seen', source_url: 'https://example.com/a', source_label: 'Ex' }, { text: 'A hunch' }],
    });
    let idea = await service.findById(user.id, made.id);
    assert.deepEqual(idea, await service.findOne(user.id, ...scope, made.id));
    assert.deepEqual([idea.title, idea.summary, idea.state, idea.revision, idea.working_agent], ['Dark mode', 'At night', 'open', 1, 'claude']);
    assert.deepEqual(idea.points, { for: ['Easy'], against: [], open: [] });
    assert.deepEqual(idea.findings.map((f) => f.guess), [false, true]);
    assert.deepEqual([idea.counts.sources, idea.counts.for, idea.counts.questions], [1, 1, 0]);
    assert.deepEqual([idea.page.blocks, idea.page.revision, idea.page.state], [[], 1, 'open']);
    assert.deepEqual(idea.turns.map((t) => [t.author_kind, t.author_name, t.role]), [['ai', 'claude', 'builds']]);
    assert.deepEqual([idea.links, idea.originals, idea.goal, idea.combined_into_id], [[], [], null, null]);

    // Then blocks; the card keeps only the drawing and the questions it needs.
    const blocks = [plain, choice, flow, followed, other];
    idea = await service.update(ai, ...scope, made.id, { base_revision: 1, blocks, title: 'Dark', points: { against: ['Work'] } });
    assert.deepEqual([idea.revision, idea.page.revision, idea.page.blocks.length], [2, 2, 5]);
    assert.deepEqual(idea.points, { for: ['Easy'], against: ['Work'], open: [] });
    assert.equal((await repo('ProjectDiscussion').findOneByOrFail({ id: idea.page.id })).title, 'Dark');
    const [card] = (await service.findAll(user.id, ...scope)).items;
    assert.deepEqual(card.page.blocks.map((b) => b.id), ['c', 'f', 'q']);
    assert.equal(card.counts.questions, 3);
    assert.deepEqual((await service.findEverywhere(user.id)).items, [card]);
    assert.deepEqual((await service.findEverywhere(user.id, project.id)).items, [card]);

    // Answers stay through new blocks.
    await repo('ProjectDiscussion').update(idea.page.id, { answers: { c: { value: 'a', revision: 2 } } });
    idea = await service.update(person, ...scope, made.id, { base_revision: 2, blocks: [choice] });
    assert.deepEqual([idea.page.answers, idea.page.state, idea.page.summary.answers[0].answer], [{ c: { value: 'a', revision: 2 } }, 'answered', 'Menu']);

    // A stale base and a bad address change nothing.
    await assert.rejects(service.update(ai, ...scope, made.id, { base_revision: 2, title: 'Late', blocks: [plain] }),
      (error) => code(2)(error) && error.getResponse().revision === 3);
    for (const source_url of ['javascript:alert(1)', 'nonsense', 'data:text/html,x']) {
      await assert.rejects(service.update(ai, ...scope, made.id, { base_revision: 3, title: 'Bad', findings: [{ text: 'x', source_url }] }), code(5));
      await assert.rejects(service.create(ai, ...scope, { title: 'Bad', findings: [{ text: 'x', source_url }] }), code(5));
    }
    await assert.rejects(service.update(ai, ...scope, made.id, { base_revision: 3, blocks: [{ id: 'x', kind: 'nope' }] }), code(5));
    await assert.rejects(service.create(ai, ...scope, { title: 'Bad', blocks: [{ id: 'x', kind: 'nope' }] }), code(5));
    const same = await service.findById(user.id, made.id);
    assert.deepEqual([same.title, same.revision, same.findings.length], ['Dark', 3, 2]);
    assert.equal(await repo('ProjectIdea').count(), 1);
    assert.equal(await repo('ProjectDiscussion').count(), 1);

    // Findings: replaced by id, added, removed.
    const [first, second] = same.findings;
    idea = await service.update(ai, ...scope, made.id, {
      base_revision: 3, remove_findings: [second.id], findings: [{ id: first.id, text: 'Seen twice' }, { text: 'New' }],
    });
    assert.deepEqual(idea.findings.map((f) => [f.id === first.id, f.text, f.guess]), [[true, 'Seen twice', true], [false, 'New', true]]);

    // The talk: three turns for a side, until a person writes.
    const say = (writer, role) => service.turn(writer, ...scope, made.id, { text: 'Hm', role });
    await say(ai); // the third "builds" with the ones below
    await say(ai);
    await assert.rejects(say(ai), code(4));
    await Promise.all([say(ai, 'doubts'), say(ai, 'doubts')]);
    const race = await Promise.allSettled([say(ai, 'doubts'), say(ai, 'doubts')]);
    assert.deepEqual(race.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
    const before = (await service.findById(user.id, made.id));
    idea = await say(person, 'doubts');
    assert.deepEqual([idea.revision, idea.turns.at(-1).role, idea.turns.at(-1).author_name], [before.revision, null, 'wes']);
    assert.ok(idea.updated_at > before.updated_at);
    assert.equal(idea.working_at.getTime(), before.working_at.getTime(), 'a person is not working on it');
    await say(ai);

    // Someone who cannot open the project finds nothing.
    const out = { ...person, id: stranger.id };
    assert.deepEqual((await service.findEverywhere(stranger.id)).items, []);
    for (const call of [
      () => service.findEverywhere(stranger.id, project.id),
      () => service.findAll(stranger.id, ...scope),
      () => service.findById(stranger.id, made.id),
      () => service.findOne(stranger.id, ...scope, made.id),
      () => service.create(out, ...scope, { title: 'x' }),
      () => service.update(out, ...scope, made.id, { base_revision: 4, title: 'x' }),
      () => service.turn(out, ...scope, made.id, { text: 'x' }),
      () => service.findAll(user.id, uuid(), project.id),
      () => service.findOne(user.id, ...scope, uuid()),
    ]) await assert.rejects(call(), code(1));

    // The edge refuses empty and long texts.
    const refused = async (Dto, body) => (await validate(plainToInstance(Dto, body), { whitelist: true, forbidNonWhitelisted: true })).length;
    assert.equal(await refused(CreateIdeaDto, { title: ' T ', points: { for: ['a'] }, findings: [{ text: 'x' }] }), 0);
    for (const body of [{ title: ' ' }, { title: 'x'.repeat(201) }, { title: 'x', points: { for: [' '] } },
      { title: 'x', points: { open: Array(21).fill('a') } }, { title: 'x', findings: [{ text: '' }] }, { title: 'x', state: 'goal' }]) {
      assert.equal(await refused(CreateIdeaDto, body), 1, JSON.stringify(body));
    }
    assert.equal(await refused(UpdateIdeaDto, { title: 'x' }), 1);
    assert.equal(await refused(IdeaTurnDto, { text: 'x'.repeat(4001) }), 1);

    // An idea is not a goal: not on the board, not in the backlog.
    const access = new ProjectAccessService(repo('User'), repo('ProjectMember'), repo('Project'), repo('Organization'));
    const goals = new GoalsService(db, new ProjectsService(repo('Project'), access, db, {}), access, {}, {}, {});
    assert.deepEqual((await goals.list(user.id, { projectId: project.id })).items, []);
    assert.deepEqual((await goals.list(user.id, { stage: 'backlog' })).items, []);
    assert.equal(await repo('Task').count(), 0);

    // Deleted is gone for readers; a goal idea stays readable but closed to changes.
    await repo('ProjectIdea').update(made.id, { state: 'goal' });
    assert.equal((await service.findById(user.id, made.id)).state, 'goal');
    assert.deepEqual((await service.findAll(user.id, ...scope)).items, []);
    await assert.rejects(service.update(person, ...scope, made.id, { base_revision: 4, title: 'x' }), code(3));
    await repo('ProjectIdea').update(made.id, { state: 'deleted' });
    await assert.rejects(service.findById(user.id, made.id), code(1));
    await assert.rejects(service.turn(person, ...scope, made.id, { text: 'x' }), code(1));

    // Every event came after its commit, and the stream sends it only to those who may read the project.
    const sent = await Promise.all(seen);
    assert.ok(sent.length > 5 && sent.every(({ event, rows }) => event.type === 'idea' && rows.length === 1));
    assert.deepEqual(sent.slice(0, 2).map(({ rows }) => rows[0].revision), [1, 2]);
    const toMessage = (userId) => GoalJobsService.prototype.toMessage.call(
      { access, logger: { debug() {} } }, userId, sent[0].event);
    assert.deepEqual(await toMessage(user.id), { type: 'idea', data: { type: 'idea', projectId: project.id, ideaId: made.id } });
    assert.equal(await toMessage(stranger.id), null);

    await db.query('DELETE FROM projects WHERE id=$1', [project.id]);
    assert.equal(await repo('ProjectIdea').count(), 0);
    await migration.down(runner);
    console.log('ideas self-check ok');
  } finally {
    await runner.release();
    await db.destroy();
  }
}).catch((err) => {
  console.error(err);
  process.exit(1);
});
