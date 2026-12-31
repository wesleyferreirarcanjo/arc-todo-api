import { NotFoundException } from '@nestjs/common';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DataSource, DataSourceOptions } from 'typeorm';
import { entities } from '../database/database.config';
import { SkillLibrary1790902144000 } from '../migrations/1790902144000-SkillLibrary';
import { Organization } from '../organizations/organization.entity';
import { ProjectAccessService } from '../projects/project-access.service';
import { ProjectMember } from '../projects/project-member.entity';
import { Project } from '../projects/project.entity';
import { User } from '../users/user.entity';
import { SkillLibraryService } from './skill-library.service';

const { withCluster } = require('../../scripts/pg-cluster');
const [alice, bob, first, second] = Array.from({ length: 4 }, () => randomUUID());
const skill = {
  kind: 'skill', sourceKey: 'writer', name: 'Write', provider: 'Vendor',
  summary: 'Create docs', tags: ['text', 'docs'], filePath: 'skills/writer/SKILL.md',
  agentModes: { codex: 'auto', claude: 'manual', antigravity: 'unverified' },
  links: [{ kind: 'server', sourceKey: 'arc' }], revision: '1',
};
const server = { ...skill, kind: 'server', sourceKey: 'arc', name: 'Arc', tags: ['docs'], links: [] };
function report(n: number, entries: object[] = [skill, server], complete = true) {
  return {
    schemaVersion: 1, sourceId: 'local', revision: String(n),
    capturedAt: new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString(),
    partitions: [{ key: 'main', complete, entries }],
  };
}

async function check(db: DataSource) {
  const acl = new ProjectAccessService(
    db.getRepository(User), db.getRepository(ProjectMember),
    db.getRepository(Project), db.getRepository(Organization),
  );
  const library = new SkillLibraryService(db, acl);
  const org = await db.getRepository(Organization).save({ name: 'test', slug: 'test' });
  for (const [id, username] of [[alice, 'Alice'], [bob, 'Bob']]) {
    await db.getRepository(User).insert({ id, username, passwordHash: '-' });
  }
  for (const [id, acronym] of [[first, 'aaa'], [second, 'bbb']]) {
    await db.getRepository(Project).insert({ id, name: acronym, acronym, organizationId: org.id });
  }
  const members = db.getRepository(ProjectMember);
  await members.insert([{ userId: alice, projectId: first }, { userId: bob, projectId: second }]);
  const mine = { scope: 'mine' };
  const project = { scope: 'project', projectId: first };
  const hidden = { status: 404 };
  const bad = { status: 400 };
  const firstResult = await library.snapshot(alice, report(1));
  assert.equal(firstResult.changed, true);
  assert.equal((await library.snapshot(alice, report(1))).changed, false);
  await assert.rejects(library.snapshot(alice, report(0)), bad);
  await library.snapshot(bob, report(1, [{ ...skill, name: 'Other', tags: ['other'] }]));
  const list = await library.list(alice, { ...mine, tags: 'text,docs' });
  assert.equal(list.total, 1);
  const id = list.items[0].id;
  const related = (await library.detail(alice, id)).links[0].id;
  assert.equal((await library.list(bob, { ...mine, q: 'Write' })).total, 0);
  assert.equal((await library.list(bob, mine)).facets.tags.text, undefined);
  await assert.rejects(library.detail(bob, id), hidden);
  await assert.rejects(library.comment(bob, id, { body: 'oops' }), hidden);
  await assert.rejects(library.share(bob, id, { projectId: second }), hidden);
  await assert.rejects(library.share(alice, id, { projectId: second }), hidden);
  await assert.rejects(library.comment(alice, id, { body: '  ' }), bad);
  await library.comment(alice, id, { body: 'private' });
  const shared = await library.share(alice, id, { projectId: first });
  await assert.rejects(library.list(bob, project), hidden);
  await assert.rejects(library.detail(bob, shared.id), hidden);
  await members.insert({ userId: bob, projectId: first });
  const copy = await library.detail(bob, shared.id);
  assert.equal(copy.filePath, undefined);
  assert.equal(copy.agentModes, undefined);
  assert.deepEqual(copy.links, []);
  assert.deepEqual(await library.comments(bob, shared.id), []);
  await library.comment(bob, shared.id, { body: 'shared' });
  const sharedServer = await library.share(alice, related, { projectId: first });
  await members.delete({ userId: bob, projectId: first });
  await assert.rejects(library.comments(bob, shared.id), hidden);
  await assert.rejects(library.list(bob, project), hidden);
  const partial = await library.snapshot(alice, report(2, [], false));
  assert.equal(partial.partial, true);
  assert.deepEqual(partial.lastSuccessfulAt, firstResult.lastSuccessfulAt);
  assert.equal((await library.list(alice, mine)).total, 2);
  await library.snapshot(alice, report(3, []));
  await assert.rejects(library.detail(alice, id), hidden);
  const renamed = report(4, [{ ...skill, name: 'Rename' }, server]);
  const race = await Promise.all([library.snapshot(alice, renamed), library.snapshot(alice, renamed)]);
  assert.equal(race.filter(r => r.changed).length, 1);
  assert.equal((await library.comments(alice, id))[0].body, 'private');
  assert.equal((await library.detail(alice, shared.id)).name, 'Write');
  assert.equal((await library.share(alice, id, { projectId: first })).id, shared.id);
  assert.equal((await library.detail(alice, shared.id)).links[0].id, sharedServer.id);
  assert.equal((await library.comments(alice, shared.id))[0].body, 'shared');
  await assert.rejects(library.snapshot(alice, { ...report(5), requestId: randomUUID() }), hidden);
  for (const field of [{ ownerId: bob }, { summary: 'token=xyz' }, { instructions: '<script>call()</script>' },
    { filePath: 'C:/local/read.md' }, { usage: 'see /home/user/file' }]) {
    await assert.rejects(library.snapshot(alice, report(5, [{ ...skill, ...field }])), bad);
  }
  const rejecting = new SkillLibraryService(db, acl, {
    async completeSnapshot() { throw new NotFoundException(); },
  });
  await assert.rejects(rejecting.snapshot(alice, { ...report(5, []), requestId: randomUUID() }), hidden);
  assert.equal((await library.detail(alice, id)).name, 'Rename');
  const repeated = Array.from({ length: 55 }, (_, i) => ({ ...skill, sourceKey: 'writer-' + i }));
  await library.snapshot(alice, report(5, repeated));
  const filters = { ...mine, source: 'Vendor', agent: 'codex', q: 'doc' };
  const page = await library.list(alice, filters);
  assert.equal(page.items.length, 50);
  assert.equal(page.facets.tags.docs, 55);
  const next = await library.list(alice, { ...filters, cursor: page.nextCursor });
  assert.equal(next.nextCursor, null);
  assert.equal(new Set([...page.items, ...next.items].map(item => item.id)).size, 55);
  assert.equal((await library.list(alice, { ...mine, agent: 'antigravity' })).total, 0);
  await assert.rejects(library.list(alice, { ...mine, cursor: 'invalid' }), bad);
}

withCluster(async (options: DataSourceOptions) => {
  const db = await new DataSource({ ...options, entities, synchronize: true }).initialize();
  const migration = new SkillLibrary1790902144000();
  const runner = db.createQueryRunner();
  try {
    await migration.down(runner);
    await migration.up(runner);
    await check(db);
    await migration.down(runner);
    assert.equal(await runner.hasTable('skill_entries'), false);
  } finally {
    await runner.release();
    await db.destroy();
  }
}).catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
