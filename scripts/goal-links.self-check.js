// What was made for a goal, read from both sides, against a real database.
const assert = require('node:assert/strict');
const { randomUUID: uuid } = require('node:crypto');
const { DataSource } = require('typeorm');
const { withCluster } = require('./pg-cluster');
const { entities } = require('../dist/database/database.config');
const { GoalLinksService, linkRuns, writeRunProof } = require('../dist/goals/goal-links.service');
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
