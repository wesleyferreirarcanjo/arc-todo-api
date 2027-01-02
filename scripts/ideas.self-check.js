// Ideas against a real database: the migration, the routes' service, the talk, access, the live event,
// and what a person decides: goal, delete, restore and combine.
const assert = require('node:assert/strict');
const { randomUUID: uuid } = require('node:crypto');
const { plainToInstance } = require('class-transformer');
const { validate } = require('class-validator');
const { DataSource } = require('typeorm');
const { withCluster } = require('./pg-cluster');
const { entities } = require('../dist/database/database.config');
const { Ideas1790902171000 } = require('../dist/migrations/1790902171000-Ideas');
const { DesignOrganization1790900900000 } = require('../dist/migrations/1790900900000-DesignOrganization');
const { CreateIdeaDto, UpdateIdeaDto, IdeaTurnDto, TalkTextDto } = require('../dist/ideas/dto/idea.dto');
const { IdeasService } = require('../dist/ideas/ideas.service');
const { DiscussionsService } = require('../dist/discussions/discussions.service');
const { CreateDiscussionDto, UpdateDiscussionDto } = require('../dist/discussions/dto/discussion.dto');
const { GoalsEventsService } = require('../dist/goals/goals-events.service');
const { GoalJobsService } = require('../dist/goals/goal-jobs.service');
const { GoalsService } = require('../dist/goals/goals.service');
const { ProjectAccessService } = require('../dist/projects/project-access.service');
const { ProjectsService } = require('../dist/projects/projects.service');
const { TasksService } = require('../dist/tasks/tasks.service');
const { linksOf } = require('../dist/goals/goal-links.service');
const { PersonOnlyGuard } = require('../dist/goals/needs.controller');
const { IdeasController } = require('../dist/ideas/ideas.controller');
const { WireframesService } = require('../dist/wireframes/wireframes.service');
const { DesignService } = require('../dist/design/design.service');
const { DesignOrganizationService } = require('../dist/design/design-organization.service');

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
    const access = new ProjectAccessService(repo('User'), repo('ProjectMember'), repo('Project'), repo('Organization'));
    const projects = new ProjectsService(repo('Project'), access, db, {});
    const recorded = [];
    const quiet = { record(row) { recorded.push(row); }, async notifyUser() {}, async emitTaskIfQueued() {}, async removeTaskFromAllQueues() {} };
    const tasks = new TasksService(repo('Task'), repo('TaskHistoryEntry'), repo('TaskEvidence'),
      projects, access, db, {}, quiet, quiet, quiet, quiet, { attach: async () => {} }, { get: () => undefined });
    const goals = new GoalsService(db, projects, access, tasks, quiet, quiet, events);
    const service = new IdeasService(db, events, goals);
    // Read on another connection at the moment of the event: only committed rows show.
    const seen = [];
    events.events$.subscribe((event) => event.type === 'idea' &&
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
    assert.deepEqual([idea.comment_waits, ...idea.findings.map((f) => f.agent)], [false, 'claude', 'claude']);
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
    // The question answered last is in the card too, because it decides which drawing shows.
    const last = blocks.find((b) => b.options && !['c', 'f', 'q'].includes(b.id));
    await repo('ProjectDiscussion').update(idea.page.id, { answers: { [last.id]: { value: last.options[0].id, revision: 2, at: '2027-01-02T10:00:00.000Z' } } });
    assert.ok((await service.findAll(user.id, ...scope)).items[0].page.blocks.some((b) => b.id === last.id));
    await repo('ProjectDiscussion').update(idea.page.id, { answers: {} });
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
      base_revision: 3, remove_findings: [second.id], findings: [{ id: first.id, text: 'Seen twice' }, { text: 'New' }], agent: 'codex',
    });
    assert.deepEqual(idea.findings.map((f) => f.agent), ['codex', 'codex']);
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
    const waits = async () => (await service.findEverywhere(user.id)).items.find((i) => i.id === made.id).comment_waits;
    assert.deepEqual([idea.comment_waits, await waits()], [true, true], 'a comment waits for the next AI run');
    assert.equal(idea.working_at.getTime(), before.working_at.getTime(), 'a person is not working on it');
    await say(ai);
    assert.equal(await waits(), false);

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

    // What only a person may do.
    const allows = (headers) => new PersonOnlyGuard().canActivate({ switchToHttp: () => ({ getRequest: () => ({ headers }) }) });
    const origin = process.env.CORS_ORIGIN ?? 'http://localhost:5173';
    assert.ok(allows({ origin }));
    assert.throws(() => allows({ origin, 'x-arc-source': 'mcp' }));
    assert.throws(() => allows({}));
    const routes = Object.getOwnPropertyNames(IdeasController.prototype);
    for (const route of ['goal', 'remove', 'restore']) {
      assert.deepEqual(Reflect.getMetadata('__guards__', IdeasController.prototype[route]), [PersonOnlyGuard], route);
    }
    assert.ok(routes.indexOf('refused') < routes.indexOf('findOne'), 'refused is not an id');

    // An idea with a page, a second discussion page, a wireframe and a design page of a design project.
    await db.query('DROP TABLE IF EXISTS project_design_page_tasks, project_design_page_tags, project_design_tags, project_design_folders CASCADE');
    await db.query('ALTER TABLE project_design_pages DROP COLUMN IF EXISTS folder_id');
    await new DesignOrganization1790900900000().up(runner);
    const studio = await repo('Project').save({ organizationId: org.id, name: 'Draw', acronym: 'drw', nextTaskNumber: 1 });
    await repo('ProjectMember').save({ userId: user.id, projectId: studio.id });
    await repo('ProjectDesign').save({ projectId: studio.id, title: 'Design' });
    const wireframes = new WireframesService(repo('ProjectWireframe'), projects, events);
    const designs = new DesignService(repo('ProjectDesign'), repo('ProjectDesignPage'), repo('ProjectDesignAsset'),
      repo('ProjectDesignComponent'), repo('User'), db, projects, new DesignOrganizationService(db), {}, events);
    const full = await service.create(ai, ...scope, {
      title: 'Search', summary: 'Find it fast', blocks: [choice],
      points: { for: ['Quick'], against: ['Costs'], open: ['Which index?'] },
      findings: [{ text: 'Seen', source_url: 'https://example.com/a' }, { text: 'A hunch' }],
    });
    await repo('ProjectDiscussion').update(full.page.id, { answers: { c: { value: 'a', revision: 1 } } });
    const more = await repo('ProjectDiscussion').save({ projectId: project.id, title: 'More', blocks: [], taskIds: [uuid()], createdById: user.id });
    const kept = more.taskIds[0];
    await repo('ProjectIdeaLink').insert({ ideaId: full.id, kind: 'discussion', refId: more.id });
    const drawn = await wireframes.create(user.id, ...scope, { title: 'Wire', idea_id: full.id });
    const design = await designs.createPage(user.id, org.id, studio.id, { name: 'Board', idea_id: full.id });
    assert.deepEqual((await service.findById(user.id, full.id)).links.map((l) => l.kind).sort(), ['design', 'discussion', 'wireframe']);
    await assert.rejects(wireframes.create(user.id, org.id, studio.id, { title: 'Wrong', idea_id: full.id }), code(1));
    await assert.rejects(wireframes.create(user.id, ...scope, { title: 'Wrong', idea_id: uuid() }), code(1));
    await assert.rejects(wireframes.create(user.id, ...scope, { title: 'Wrong', idea_id: made.id }), code(1));
    assert.equal(await repo('ProjectWireframe').count(), 1);

    // A failure inside the goal leaves the idea open and says nothing.
    const broken = new IdeasService(db, events, Object.assign(Object.create(goals), {
      write: async (...args) => {
        await goals.write(...args);
        throw new Error('boom');
      },
    }));
    const quietSince = [seen.length, recorded.length];
    await assert.rejects(broken.goal(person, ...scope, full.id), /boom/);
    assert.deepEqual([seen.length, recorded.length], quietSince);
    assert.equal(await repo('Task').count(), 0);
    assert.equal((await service.findById(user.id, full.id)).state, 'open');
    assert.deepEqual((await goals.list(user.id, { projectId: project.id })).items, []);

    // Two requests at once give one goal.
    const [one, two] = await Promise.all([service.goal(person, ...scope, full.id), service.goal(person, ...scope, full.id)]);
    assert.deepEqual(one.goal, two.goal);
    assert.equal(await repo('Task').count(), 1);
    assert.deepEqual([one.idea.state, one.idea.goal], ['goal', one.goal]);
    assert.deepEqual((await service.goal(person, ...scope, full.id)).goal, one.goal);
    assert.equal(recorded.length, quietSince[1] + 1);
    const [listed] = (await goals.list(user.id, { projectId: project.id })).items;
    assert.deepEqual([listed.id, listed.stage, listed.addedBy], [one.goal.id, 'backlog', 'person']);
    const task = await repo('Task').findOneByOrFail({ id: one.goal.id });
    assert.deepEqual([task.title, task.goalObjective], ['Search', 'Find it fast']);
    assert.deepEqual(task.goalLimits, [
      'Decided: Where? Menu', 'Speaks for it: Quick', 'Speaks against it: Costs', 'Still open: Which index?',
      'Found: Seen (https://example.com/a)', 'Guess, no source: A hunch',
    ]);
    const links = (await linksOf(db.manager, task, org.id, user.id)).map((l) => `${l.kind} ${l.refId}`).sort();
    assert.deepEqual(links, [`design ${design.id}`, `discussion ${full.page.id}`, `discussion ${more.id}`, `wireframe ${drawn.id}`].sort());
    assert.deepEqual((await repo('ProjectDiscussion').findOneByOrFail({ id: more.id })).taskIds, [kept, task.id]);

    // A chosen idea is closed to every write.
    await assert.rejects(service.turn(person, ...scope, full.id, { text: 'x' }), code(3));
    await assert.rejects(service.remove(person, ...scope, full.id), code(3));
    await assert.rejects(wireframes.create(user.id, ...scope, { title: 'Late', idea_id: full.id }), code(3));
    await assert.rejects(designs.createPage(user.id, org.id, studio.id, { name: 'Late', idea_id: full.id }), code(3));
    assert.equal(await repo('ProjectDesignPage').count(), 1);

    // Delete keeps title and reason for the AIs; restore brings everything back.
    const gone = await service.create(ai, ...scope, { title: 'Gone', summary: 'Secret', text: 'Why not', blocks: [choice] });
    await wireframes.create(user.id, ...scope, { title: 'Kept', idea_id: gone.id });
    const was = await service.findById(user.id, gone.id);
    await assert.rejects(service.restore(person, ...scope, gone.id), code(5));
    await service.remove(person, ...scope, gone.id);
    assert.ok(!(await service.findAll(user.id, ...scope)).items.some((i) => i.id === gone.id));
    await service.remove(person, ...scope, gone.id, 'Too big');
    assert.deepEqual(await service.refused(user.id, ...scope), {
      items: [{ title: 'Gone', reason: 'Too big' }, { title: 'Dark', reason: null }],
    });
    await assert.rejects(service.refused(stranger.id, ...scope), code(1));
    const back = await service.restore(person, ...scope, gone.id);
    for (const key of ['title', 'summary', 'state', 'turns', 'links', 'page']) assert.deepEqual(back[key], was[key], key);

    // Combine: the first page, everything both say, and the originals stay readable.
    const left = await service.create(ai, ...scope, {
      title: 'Left', summary: 'L', blocks: [choice], points: { for: ['Same', 'Left'] }, findings: [{ text: 'Both' }],
    });
    await repo('ProjectDiscussion').update(left.page.id, { answers: { c: { value: 'a', revision: 1 } } });
    const right = await service.create(ai, ...scope, {
      title: 'Right', summary: 'R', points: { for: ['Same'] }, findings: [{ text: 'Both' }, { text: 'Right only' }],
    });
    const joined = await service.combine(ai, ...scope, { idea_ids: [left.id, right.id], title: 'Joined', agent: 'codex' });
    assert.deepEqual([joined.title, joined.summary, joined.working_agent], ['Joined', 'L\n\nR', 'codex']);
    assert.deepEqual(joined.points.for, ['Same', 'Left']);
    assert.deepEqual(joined.findings.map((f) => f.text), ['Both', 'Right only']);
    assert.ok(!joined.findings.some((f) => [...left.findings, ...right.findings].some((old) => old.id === f.id)));
    assert.deepEqual([joined.page.blocks, joined.page.answers, joined.page.state], [left.page.blocks, { c: { value: 'a', revision: 1 } }, 'answered']);
    assert.deepEqual(joined.originals.map((o) => o.title), ['Left', 'Right']);
    assert.deepEqual(joined.links.map((l) => l.ref_id).sort(), [left.page.id, right.page.id].sort());
    const open = (await service.findAll(user.id, ...scope)).items.map((i) => i.id);
    assert.ok(open.includes(joined.id) && !open.includes(left.id) && !open.includes(right.id));
    for (const id of [left.id, right.id]) {
      const original = await service.findById(user.id, id);
      assert.deepEqual([original.state, original.combined_into_id], ['combined', joined.id]);
    }
    const elsewhere = await service.create(ai, org.id, studio.id, { title: 'Elsewhere' });
    const count = await repo('ProjectIdea').count();
    const combine = (...idea_ids) => service.combine(person, ...scope, { idea_ids, title: 'No' });
    await assert.rejects(combine(joined.id), code(5));
    await assert.rejects(combine(joined.id, joined.id), code(5));
    await assert.rejects(combine(joined.id, elsewhere.id), code(1));
    await assert.rejects(combine(joined.id, left.id), code(3));
    const many = { for: Array.from({ length: 11 }, (_, i) => `a${i}`) };
    const big = await service.create(ai, ...scope, { title: 'Big', points: many });
    const bigger = await service.create(ai, ...scope, { title: 'Bigger', points: { for: many.for.map((p) => `b${p}`) } });
    await assert.rejects(combine(big.id, bigger.id), code(5));
    assert.equal(await repo('ProjectIdea').count(), count + 2);

    // The texts to start a talk, and a second AI on one idea.
    const { text } = await service.talkText(user.id, ...scope, { tool: 'codex', theme: 'Night' });
    assert.ok(text.startsWith('$arc-todo-goals talk about an idea in Arc Todo project arc\n') && text.includes('\nThe idea: Night\n'));
    const wrong = await service.talkText(user.id, ...scope, { tool: 'other', idea_id: joined.id });
    assert.ok(wrong.text.includes(`get_idea(idea_id="${joined.id}") first. Idea: Joined\n`));
    await assert.rejects(service.talkText(user.id, ...scope, { tool: 'codex', idea_id: elsewhere.id }), code(1));
    await assert.rejects(service.talkText(stranger.id, ...scope, { tool: 'codex' }), code(1));
    assert.equal(await refused(TalkTextDto, { tool: 'codex', theme: 'a\nb' }), 0);
    assert.equal(await refused(TalkTextDto, { tool: 'codex', theme: 'x'.repeat(1001) }), 1);
    assert.equal(await refused(TalkTextDto, { tool: 'vim' }), 1);

    // The drawing of a card: every drawing that can be the visible one, and every question that decides it.
    const ask = (id, when) => ({ id, kind: 'choice', question: `${id}?`, options: [{ id: 'y', label: 'Y' }], ...(when && { when }) });
    const drawn2 = (id, when) => ({ id, kind: 'sketch', html: '<p>x</p>', ...(when && { when }) });
    const chain = [ask('q1'), ask('q2', { q1: ['y'] }), ask('free'), drawn2('s1', { q2: ['y'] }), drawn2('s2'), drawn2('s3')];
    const chained = await service.create(ai, ...scope, { title: 'Chain', blocks: chain });
    assert.deepEqual(chained.page.blocks.length, 6);
    const chainCard = async () => (await service.findAll(user.id, ...scope)).items.find((i) => i.id === chained.id);
    assert.deepEqual((await chainCard()).page.blocks.map((b) => b.id), ['q1', 'q2', 's1', 's2']);
    // A hidden question is not counted.
    assert.equal((await chainCard()).counts.questions, 2);

    // Question pages name their ideas.
    const pages = new DiscussionsService(db, projects, access, events);
    const told = [];
    events.events$.subscribe((event) => event.type === 'idea' && told.push(event.ideaId));
    const heard = () => told.splice(0).sort();
    const sorted = (...list) => list.map((i) => i.id).sort();

    await pages.answer(user.id, ...scope, chained.page.id, { q1: { value: 'y' } });
    assert.deepEqual(heard(), [chained.id]);
    assert.equal((await chainCard()).counts.questions, 2);
    assert.deepEqual((await service.findById(user.id, chained.id)).page.summary.answers.map((a) => a.answer), ['Y']);
    assert.deepEqual((await pages.findById(user.id, chained.page.id)).idea_ids, [chained.id]);

    const [a, b, closed] = await Promise.all(['A', 'B', 'Closed'].map((title) => service.create(ai, ...scope, { title })));
    const page = { title: 'More', blocks: [ask('m')] };
    const total = await repo('ProjectDiscussion').count();
    await repo('ProjectIdea').update(closed.id, { state: 'goal' });
    await assert.rejects(pages.create(user.id, ...scope, { ...page, idea_ids: [a.id, closed.id] }), code(3));
    for (const id of [elsewhere.id, uuid()]) {
      await assert.rejects(pages.create(user.id, ...scope, { ...page, idea_ids: [a.id, id] }), code(1));
    }
    assert.equal(await repo('ProjectDiscussion').count(), total);
    assert.equal(await repo('ProjectIdeaLink').countBy({ ideaId: a.id }), 0);

    heard();
    const asked = await pages.create(user.id, ...scope, { ...page, idea_ids: [a.id, b.id.toUpperCase(), a.id] });
    assert.deepEqual([asked.idea_ids, heard()], [sorted(a, b), sorted(a, b)]);
    assert.deepEqual((await service.findById(user.id, a.id)).links.map((l) => l.ref_id), [asked.id]);

    const next = await pages.create(user.id, ...scope, { ...page, follows: asked.id });
    assert.deepEqual(next.idea_ids, sorted(a, b));
    assert.deepEqual((await pages.create(user.id, ...scope, { ...page, follows: asked.id, idea_ids: [] })).idea_ids, []);
    // The next page of an idea's own page belongs to that idea.
    const after = await pages.create(user.id, ...scope, { ...page, follows: a.page.id });
    assert.deepEqual([after.idea_ids, (await service.findById(user.id, a.id)).links.length], [[a.id], 3]);

    // Left out changes nothing; a closed idea stays linked, can be taken off and cannot come back.
    await repo('ProjectIdea').update(b.id, { state: 'goal' });
    let revision = asked.revision;
    const save = async (body) => {
      const saved = await pages.update(user.id, ...scope, asked.id, { base_revision: revision, ...body });
      revision = saved.revision;
      return saved;
    };
    heard();
    assert.deepEqual((await save({ title: 'Renamed' })).idea_ids, sorted(a, b));
    assert.deepEqual(heard(), sorted(a, b));
    assert.deepEqual((await save({ idea_ids: [a.id, b.id] })).idea_ids, sorted(a, b));
    heard();
    assert.deepEqual((await save({ idea_ids: [a.id] })).idea_ids, [a.id]);
    assert.deepEqual(heard(), sorted(a, b), 'the idea taken off is told too');
    await assert.rejects(save({ idea_ids: [a.id, b.id] }), code(3));
    await assert.rejects(save({ idea_ids: [elsewhere.id] }), code(1));
    await assert.rejects(pages.update(user.id, ...scope, asked.id, { base_revision: 1, idea_ids: [] }),
      (error) => error.getResponse().code === 'ERR-ARC-DISC-02');
    assert.deepEqual((await pages.findById(user.id, asked.id)).idea_ids, [a.id]);

    // A deleted idea is not shown, and its link waits for a restore.
    await service.remove(person, ...scope, a.id);
    assert.deepEqual((await save({ idea_ids: [] })).idea_ids, []);
    await service.restore(person, ...scope, a.id);
    assert.deepEqual((await pages.findById(user.id, asked.id)).idea_ids, [a.id]);

    // An idea's own page is never linked to it.
    const own = await pages.update(user.id, ...scope, chained.page.id, { base_revision: 1, idea_ids: [chained.id] });
    assert.deepEqual(own.idea_ids, [chained.id]);
    assert.equal(await repo('ProjectIdeaLink').countBy({ ideaId: chained.id }), 0);

    // An ordinary page says nothing.
    heard();
    const ordinary = await pages.create(user.id, ...scope, page);
    await pages.answer(user.id, ...scope, ordinary.id, { m: { value: 'y' } });
    await pages.update(user.id, ...scope, ordinary.id, { base_revision: 1, title: 'Still ordinary' });
    assert.deepEqual([ordinary.idea_ids, heard()], [[], []]);

    // The idea and its page saved at the same moments do not block each other.
    const fresh = await service.create(ai, ...scope, { title: 'Race', blocks: [ask('r')] });
    for (let i = 0; i < 5; i++) {
      const now = await service.findById(user.id, fresh.id);
      const results = await Promise.allSettled([
        service.update(ai, ...scope, fresh.id, { base_revision: now.revision, blocks: [ask('r')] }),
        pages.update(user.id, ...scope, fresh.page.id, { base_revision: now.page.revision, idea_ids: [a.id, fresh.id] }),
        pages.answer(user.id, ...scope, fresh.page.id, { r: { value: 'y' } }),
      ]);
      for (const { reason } of results) assert.ok(!reason || reason.getResponse().code === 'ERR-ARC-DISC-02', reason);
    }

    for (const Dto of [CreateDiscussionDto, UpdateDiscussionDto]) {
      const body = Dto === CreateDiscussionDto ? page : { base_revision: 1 };
      assert.equal(await refused(Dto, { ...body, idea_ids: [a.id] }), 0);
      assert.equal(await refused(Dto, { ...body, idea_ids: ['x'] }), 1);
      assert.equal(await refused(Dto, { ...body, idea_ids: Array(21).fill(a.id) }), 1);
    }

    await db.query('DELETE FROM projects WHERE id=$1', [project.id]);
    assert.equal(await repo('ProjectIdea').countBy({ projectId: project.id }), 0);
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
