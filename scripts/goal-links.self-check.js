// What was made for a goal, read from both sides, against a real database.
const assert = require('node:assert/strict');
const { randomUUID: uuid } = require('node:crypto');
const { DataSource } = require('typeorm');
const { withCluster } = require('./pg-cluster');
const { entities } = require('../dist/database/database.config');
const { GoalLinksService, linkRuns, writeRunProof } = require('../dist/goals/goal-links.service');
const { DesignOrganizationService } = require('../dist/design/design-organization.service');
const { DesignPagesOfGoals1790902158000 } = require('../dist/migrations/1790902158000-DesignPagesOfGoals');
const { DesignPagesAcrossProjects1790902159000 } = require('../dist/migrations/1790902159000-DesignPagesAcrossProjects');
const { GoalsService } = require('../dist/goals/goals.service');
const { GoalLinks1790902153000 } = require('../dist/migrations/1790902153000-GoalLinks');

withCluster(async (options) => {
  const db = await new DataSource({ ...options, entities, synchronize: true }).initialize();
  const runner = db.createQueryRunner();
  try {
    // The migration's own table replaces the synchronized one.
    await db.query('DROP TABLE goal_links');
    await new GoalLinks1790902153000().up(runner);
    const repo = (name) => db.getRepository(name);
    const org = await repo('Organization').save({ name: 'Org', slug: 'org' });
    const user = await repo('User').save({ username: 'wes', passwordHash: 'x' });
    const project = await repo('Project').save({ organizationId: org.id, name: 'Arc', acronym: 'arc', nextTaskNumber: 4 });
    const other = await repo('Project').save({ organizationId: org.id, name: 'Ide', acronym: 'ide', nextTaskNumber: 1 });
    await repo('ProjectMember').save({ userId: user.id, projectId: project.id });
    const goalOf = (taskNumber, title) =>
      repo('Task').save({ projectId: project.id, taskNumber, title, createdById: user.id });
    const goal = await goalOf(1, 'First');
    const second = await goalOf(2, 'Second');
    const service = new GoalLinksService(db, { findOne: async () => project });
    const scope = [user.id, org.id, project.id];
    const wireframe = (projectId, title) =>
      repo('ProjectWireframe').save({ projectId, title, html: '', createdById: user.id });
    const mine = await wireframe(project.id, 'Sketch');
    const foreign = await wireframe(other.id, 'Elsewhere');
    const code = (value) => (error) => error.getResponse().code === value;

    await assert.rejects(service.add(...scope, goal.id, 'wireframe', foreign.id), code('ERR-ARC-LINK-01'));
    await assert.rejects(service.add(...scope, goal.id, 'wireframe', 'nonsense'), code('ERR-ARC-LINK-01'));

    // A design page with the goal appears without a row in goal_links.
    const design = await repo('ProjectDesign').save({ projectId: project.id, title: 'Design' });
    const page = await repo('ProjectDesignPage').save({ designId: design.id, name: 'Board', kind: 'screen' });
    await repo('DesignPageTask').save({ pageId: page.id, taskId: goal.id });

    const { items } = await service.add(...scope, goal.id, 'wireframe', mine.id);
    assert.deepEqual(items.map((l) => [l.kind, l.label]), [['wireframe', 'Sketch'], ['design', 'Board']]);
    assert.equal(items[0].url, `/organizations/${org.id}/projects/${project.id}/wireframes/${mine.id}`);
    assert.equal(await repo('GoalLinkRow').count(), 1);

    // A page drawn for a goal is linked by the number the agent names, and can be removed and added.
    const organization = new DesignOrganizationService(db);
    const drawn = await repo('ProjectDesignPage').save({ designId: design.id, name: 'Drawn', kind: 'screen' });
    const shared = await repo('ProjectDesignPage').save({ designId: design.id, name: 'Components', kind: 'components' });
    const attached = (pageId) => repo('DesignPageTask').countBy({ pageId });
    const subtask = await repo('Task').save({
      projectId: project.id, taskNumber: 3, title: 'Part', createdById: user.id, parentTaskId: goal.id });
    for (const ref of [undefined, 'nonsense', '#ide-1', '#arc-99', '#arc-99999999999999999999999']) {
      await organization.attachGoal(db.manager, design, drawn, user.id, ref);
    }
    await organization.attachGoal(db.manager, design, shared, user.id, '#arc-1');
    assert.deepEqual([await attached(drawn.id), await attached(shared.id)], [0, 0]);
    for (const ref of ['#arc-3', '#Arc-1']) await organization.attachGoal(db.manager, design, drawn, user.id, ref);
    const of = (kind, refId) => service.goalsOf(...scope, kind, refId).then((r) => r.items.map((g) => g.displayId));
    assert.deepEqual(await of('design', drawn.id), ['#arc-1']);
    await service.remove(...scope, goal.id, 'design', drawn.id);
    assert.equal(await attached(drawn.id), 0);
    await service.add(...scope, goal.id, 'design', drawn.id);
    assert.deepEqual(await of('design', drawn.id), ['#arc-1']);
    await service.remove(...scope, goal.id, 'design', drawn.id);
    await assert.rejects(service.add(...scope, goal.id, 'design', shared.id), code('ERR-ARC-LINK-01'));

    // Pages drawn before this existed are linked once by the migration.
    await repo('ProjectDesignPage').update(drawn.id, { updatedTaskRef: '#arc-1' });
    await repo('ProjectDesignPage').update(shared.id, { updatedTaskRef: '#arc-1' });
    for (let i = 0; i < 2; i++) await new DesignPagesOfGoals1790902158000().up(runner);
    assert.deepEqual([await attached(drawn.id), await attached(shared.id)], [1, 0]);
    await repo('ProjectDesignPage').delete(drawn.id);
    await repo('Task').delete(subtask.id);

    // The design can be in another project of the organization, for a person who can open both.
    const otherDesign = await repo('ProjectDesign').save({ projectId: other.id, title: 'Shared design' });
    const away = await repo('ProjectDesignPage').save({ designId: otherDesign.id, name: 'Away', kind: 'screen', version: 2 });
    const named = async () => (await service.add(...scope, goal.id, 'wireframe', mine.id)).items.find((l) => l.label === 'Away');
    const goals = new GoalsService(db);
    const design1 = async () => (await goals.cards([goal], [project], user.id))[0].design;
    await organization.attachGoal(db.manager, otherDesign, away, user.id, '#arc-1');
    assert.equal(await attached(away.id), 1);
    assert.equal(await named(), undefined);
    assert.ok(!(await design1()).url.includes(away.id));
    await assert.rejects(service.add(...scope, goal.id, 'design', away.id), code('ERR-ARC-LINK-01'));
    await repo('ProjectMember').save({ userId: user.id, projectId: other.id });
    assert.deepEqual([(await named()).url, (await named()).review],
      [`/organizations/${org.id}/projects/${other.id}/design?page=${away.id}`, 'waiting']);
    // A writer who cannot open the goal's project links nothing, nor does another organization.
    await repo('DesignPageTask').delete({ pageId: away.id });
    const stranger = await repo('User').save({ username: 'else', passwordHash: 'x' });
    await organization.attachGoal(db.manager, otherDesign, away, stranger.id, '#arc-1');
    const farOrg = await repo('Organization').save({ name: 'Far', slug: 'far' });
    const far = await repo('Project').save({ organizationId: farOrg.id, name: 'Far', acronym: 'far', nextTaskNumber: 1 });
    await repo('ProjectMember').save({ userId: user.id, projectId: far.id });
    const farDesign = await repo('ProjectDesign').save({ projectId: far.id, title: 'Far' });
    const farPage = await repo('ProjectDesignPage').save({ designId: farDesign.id, name: 'Far', kind: 'screen' });
    await organization.attachGoal(db.manager, farDesign, farPage, user.id, '#arc-1');
    await assert.rejects(service.add(...scope, goal.id, 'design', farPage.id), code('ERR-ARC-LINK-01'));
    assert.deepEqual([await attached(away.id), await attached(farPage.id)], [0, 0]);

    // Pages a plan names are linked once by the migration, in the same organization only.
    await repo('Task').update(goal.id, { planCodeDescription: `Look at ${away.id.toUpperCase()}, ${farPage.id} and ${uuid()}` });
    for (let i = 0; i < 2; i++) await new DesignPagesAcrossProjects1790902159000().up(runner);
    assert.deepEqual([await attached(away.id), await attached(farPage.id)], [1, 0]);

    // The card opens the page that waits for a review; a page changed after its review waits again.
    const review = (id, reviewStatus, reviewedVersion) => repo('ProjectDesignPage').update(id, { reviewStatus, reviewedVersion });
    await review(page.id, 'approved', 1);
    assert.deepEqual([(await design1()).url.includes(away.id), (await design1()).toReview], [true, true]);
    await review(away.id, 'changes_requested', 2);
    assert.equal((await design1()).toReview, false);
    await review(away.id, 'approved', 1);
    assert.equal((await design1()).toReview, true);
    assert.equal((await goals.cards([goal], [project]))[0].design, undefined);
    await repo('ProjectDesignPage').delete(away.id);
    await repo('ProjectDesignPage').delete(farPage.id);

    // A discussion page that names the goal is linked without a row, and can be removed.
    await db.query(`INSERT INTO project_discussions(id, project_id, task_ids, title, blocks) VALUES ($1,$2,$3,'Plan','[]')`,
      [uuid(), project.id, [goal.id]]);
    const links = async () => (await service.add(...scope, goal.id, 'wireframe', mine.id)).items;
    const discussion = (await links()).find((l) => l.kind === 'discussion');
    assert.equal(discussion.label, 'Plan');
    assert.deepEqual((await service.goalsOf(...scope, 'discussion', discussion.refId)).items.map((g) => g.displayId), ['#arc-1']);
    await service.remove(...scope, goal.id, 'discussion', discussion.refId);
    assert.ok(!(await links()).some((l) => l.kind === 'discussion'));

    // Of a discussion with two pages only the newest is linked, and removing it removes both.
    const talk = { projectId: project.id, taskIds: [goal.id], blocks: [] };
    const first = await repo('ProjectDiscussion').save({ ...talk, title: 'One', createdAt: new Date('2026-01-01') });
    await repo('ProjectDiscussion').save({ ...talk, title: 'Two', threadId: first.id });
    const pages = (await links()).filter((l) => l.kind === 'discussion');
    assert.deepEqual(pages.map((l) => l.label), ['Two']);
    await service.remove(...scope, goal.id, 'discussion', pages[0].refId);
    assert.ok(!(await links()).some((l) => l.kind === 'discussion'));

    // Read from the drawing's side.
    await service.add(...scope, second.id, 'wireframe', mine.id);
    assert.deepEqual((await service.goalsOf(...scope, 'wireframe', mine.id)).items.map((g) => g.displayId), ['#arc-1', '#arc-2']);
    assert.deepEqual((await service.goalsOf(...scope, 'design', page.id)).items.map((g) => g.title), ['First']);

    // Deleting a goal leaves the drawing; a deleted drawing is left out and its link removed.
    await repo('Task').delete({ id: second.id });
    assert.equal(await repo('ProjectWireframe').countBy({ id: mine.id }), 1);
    assert.equal(await repo('GoalLinkRow').count(), 1);
    const temporary = await wireframe(project.id, 'Gone');
    await service.add(...scope, goal.id, 'wireframe', temporary.id);
    await repo('ProjectWireframe').delete({ id: temporary.id });
    assert.ok((await links()).every((l) => l.label !== 'Gone'));
    assert.equal(await repo('GoalLinkRow').count(), 1);

    // A card that becomes a step brings everything made for it to its module, once each.
    const module = await goalOf(10, 'Module');
    const card = await goalOf(11, 'Card');
    await service.add(...scope, card.id, 'wireframe', mine.id);
    await service.add(...scope, module.id, 'wireframe', mine.id);
    await service.add(...scope, card.id, 'design', page.id);
    await repo('ProjectDiscussion').save({ ...talk, taskIds: [card.id], title: 'About the card' });
    await repo('Task').update(card.id, { parentTaskId: module.id });
    const moved = (await service.add(...scope, module.id, 'wireframe', mine.id)).items;
    assert.deepEqual(moved.map((l) => l.label), ['Sketch', 'About the card', 'Board']);
    assert.ok((await service.goalsOf(...scope, 'design', page.id)).items.some((g) => g.title === 'Module'));
    for (const { kind, refId } of moved.slice(0, 2)) await service.remove(...scope, module.id, kind, refId);
    assert.deepEqual((await service.add(...scope, module.id, 'design', page.id)).items.map((l) => l.label), ['Board']);

    // A run started for a line proves it only when every run of the start passed.
    const line = await repo('GoalLine').save({ taskId: goal.id, position: 0, text: 'It works' });
    const workflowId = uuid();
    await repo('Workflow').save({ id: workflowId, latestRevision: 1 });
    await repo('WorkflowProject').save({ workflowId, projectId: project.id });
    await repo('WorkflowRevision').save({ workflowId, revision: 1, draft: { journey: 'Sign in' } });
    const requestId = 'r1';
    const run = (position) => repo('QaRun').save({
      id: uuid(), projectId: project.id, userId: user.id, requestId, position, fingerprint: 'f',
      createdAt: new Date(), active: true,
      state: { revision: { workflowId, draft: { journey: 'Sign in' } }, branches: [{ status: 'ready' }] },
    });
    const runs = [await run(0), await run(1)];
    const ids = runs.map((r) => r.id);
    assert.equal(await linkRuns(db, project.id, ids, uuid(), line.id), 'That goal is not in this project.');
    assert.equal(await linkRuns(db, project.id, ids, goal.id, line.id), undefined);
    assert.equal((await links()).find((l) => l.kind === 'workflow').result, 'running');

    const finish = async (id, status) => {
      const row = await repo('QaRun').findOneByOrFail({ id });
      row.active = false;
      row.state.branches[0].status = status;
      await db.transaction(async (tx) => {
        await tx.save(row);
        await writeRunProof(tx, row);
      });
    };
    const proved = () => repo('GoalLine').findOneByOrFail({ id: line.id });
    await finish(ids[0], 'passed');
    assert.equal((await proved()).done, false);
    await finish(ids[1], 'passed');
    const { done, proof } = await proved();
    assert.deepEqual([done, proof.text, proof.by], [true, 'Passed: Sign in', 'Workflow run']);
    assert.match(proof.url, /\/workflows\?view=live&run=/);
    const workflow = (await links()).find((l) => l.kind === 'workflow');
    assert.deepEqual([workflow.label, workflow.result], ['Sign in', 'passed']);
    console.log('goal links: ok');
  } finally {
    await runner.release();
    await db.destroy();
  }
});
