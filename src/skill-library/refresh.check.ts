import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DataSource, DataSourceOptions } from 'typeorm';
import { Machine } from '../control/machine.entity';
import { entities } from '../database/database.config';
import { SkillRefresh1790902145000 } from '../migrations/1790902145000-SkillRefresh';
import { ProjectAccessService } from '../projects/project-access.service';
import { Organization } from '../organizations/organization.entity';
import { Project } from '../projects/project.entity';
import { ProjectMember } from '../projects/project-member.entity';
import { User } from '../users/user.entity';
import { SkillLibraryService } from './skill-library.service';
import { RefreshJob } from './refresh-job.entity';
import { RefreshService } from './refresh.service';
import { DeviceControlService } from '../device-control/device-control.service';

const { withCluster } = require('../../scripts/pg-cluster');

withCluster(async (options: DataSourceOptions) => {
  const db = await new DataSource({ ...options, entities, synchronize: true }).initialize();
  const migration = new SkillRefresh1790902145000();
  const runner = db.createQueryRunner();
  const calls: string[] = [];
  let event = 'delivered';
  const hub = {
    async refreshInventory(source: string, requestId: string, caller: string) {
      assert.equal(source, sourceId);
      assert.equal(caller, owner);
      calls.push(requestId);
      return { id: 'command' };
    },
    async audit() { return [{ commandId: 'command', event }]; },
  };
  const service = new RefreshService(db, hub as unknown as DeviceControlService);
  const access = new ProjectAccessService(db.getRepository(User), db.getRepository(ProjectMember),
    db.getRepository(Project), db.getRepository(Organization));
  const library = new SkillLibraryService(db, access, service);
  const owner = randomUUID(), other = randomUUID(), sourceId = randomUUID();
  try {
    await migration.down(runner);
    await migration.up(runner);
    const users = db.getRepository(User);
    await users.insert([{ id: owner, username: 'Alice', passwordHash: '-' }, { id: other, username: 'Bob', passwordHash: '-' }]);
    const org = await db.getRepository(Organization).save({ name: 'test', slug: 'test' });
    const project = await db.getRepository(Project).save({ name: 'Docs', acronym: 'doc', organizationId: org.id });
    await db.getRepository(ProjectMember).insert({ userId: owner, projectId: project.id });
    const machines = db.getRepository(Machine);
    const device = await machines.save({ ownerUserId: owner, name: 'test', kind: 'ide', tokenHash: 'test',
      sourceId, lastSeenAt: new Date(), remoteEnabled: true });
    const request = { deviceId: device.id, requestId: randomUUID() };
    await assert.rejects(service.start(other, request), { status: 404 });
    for (const bad of [null, [], { ...request, requestId: 'invalid' }, { ...request, deviceId: [device.id] }]) {
      await assert.rejects(service.start(owner, bad), { status: 400 });
    }
    const ambiguous = await machines.save({ ...device, id: randomUUID(), tokenHash: 'second' });
    await assert.rejects(service.start(owner, request), { status: 404 });
    await machines.delete(ambiguous.id);
    await assert.rejects(service.start(owner, { ...request, command: 'run' }));
    for (const invalid of [{ revokedAt: new Date() }, { paused: true }, { remoteEnabled: false }, { lastSeenAt: new Date(0) }]) {
      await machines.update(device.id, { revokedAt: null, paused: false, remoteEnabled: true, lastSeenAt: new Date(), ...invalid });
      await assert.rejects(service.start(owner, request));
    }
    assert.equal(calls.length, 0);
    await machines.update(device.id, { lastSeenAt: new Date() });
    assert.deepEqual(await service.devices(owner), [{ id: device.id, name: 'test' }]);
    assert.deepEqual(await service.devices(other), []);
    const submit = (version: number, name: string, complete: boolean, ticket?: string, user = owner, source = sourceId) =>
      library.snapshot(user, {
        sourceId: source, schemaVersion: 1, revision: name, ...(ticket ? { requestId: ticket } : {}),
        capturedAt: new Date(Date.UTC(2026, 0, 1, 0, version)).toISOString(),
        partitions: [{ key: 'tools', complete, entries: complete ? [{
          sourceKey: 'writer', kind: 'skill', name, provider: 'Mine', tags: ['Claude', 'docs'], summary: 'Write docs',
          agentModes: { codex: 'auto', claude: 'manual', antigravity: 'missing' }, links: [], revision: name,
        }] : [] }],
      });
    const initial = await submit(1, 'before', true);
    const mine = { scope: 'mine' };
    const id = (await library.list(owner, mine)).items[0].id;
    const shared = await library.share(owner, id, { projectId: project.id });
    assert.equal(shared.provider, 'Alice');
    assert.deepEqual(shared.tags, ['docs']);
    const start = () => service.start(owner, { ...request, requestId: randomUUID() });
    const [first, duplicate] = await Promise.all([service.start(owner, request), service.start(owner, request)]);
    assert.equal(first.jobId, duplicate.jobId);
    assert.equal((await start()).jobId, first.jobId);
    assert.equal(calls.length, 1);
    const ticket = calls[0];
    assert.notEqual(ticket, request.requestId);
    assert.ok(!JSON.stringify(first).includes(ticket));
    assert.ok(!JSON.stringify(await db.query('SELECT * FROM skill_refresh_jobs')).includes(ticket));
    await assert.rejects(service.status(other, first.jobId), { status: 404 });
    const running = await service.status(owner, first.jobId);
    assert.equal(running.status, 'running');
    assert.deepEqual(running.lastSuccessfulAt, initial.lastSuccessfulAt);
    assert.ok(!JSON.stringify(running).includes(ticket));
    await assert.rejects(submit(2, 'bad', true, ticket, other), { status: 404 });
    await assert.rejects(submit(2, 'bad', true, ticket, owner, randomUUID()), { status: 404 });
    await assert.rejects(submit(2, 'bad', true, request.requestId), { status: 404 });
    assert.equal((await library.list(other, mine)).total, 0);
    await submit(2, 'partial', false, ticket);
    await assert.rejects(submit(3, 'replay', true, ticket), { status: 404 });
    const result = await service.status(owner, first.jobId);
    assert.equal(result.status, 'partial');
    assert.deepEqual(result.unavailableSources, ['tools']);
    assert.deepEqual(result.lastSuccessfulAt, initial.lastSuccessfulAt);
    assert.equal((await library.detail(owner, id)).name, 'before');
    const retry = await start();
    await submit(3, 'after', true, calls[1]);
    const success = await service.status(owner, retry.jobId);
    assert.equal(success.status, 'succeeded');
    assert.deepEqual(success.unavailableSources, []);
    assert.equal((await library.detail(owner, id)).name, 'after');
    assert.deepEqual(await library.detail(owner, shared.id), shared);
    const unchanged = await start();
    const same = await submit(4, 'after', true, calls[2]);
    assert.equal(same.changed, false);
    assert.ok(same.lastSuccessfulAt && success.lastSuccessfulAt && same.lastSuccessfulAt > success.lastSuccessfulAt);
    assert.deepEqual((await service.status(owner, unchanged.jobId)).lastSuccessfulAt, same.lastSuccessfulAt);
    assert.deepEqual((await library.list(owner, mine)).lastSuccessfulAt, same.lastSuccessfulAt);
    const expired = await start();
    await db.getRepository(RefreshJob).update(expired.jobId, { expiresAt: new Date(0) });
    await assert.rejects(submit(5, 'expired', true, calls[3]));
    assert.equal((await service.status(owner, expired.jobId)).errorCode, 'timeout');
    const revoked = await start();
    await machines.update(device.id, { revokedAt: new Date() });
    await assert.rejects(submit(5, 'revoked', true, calls[4]));
    assert.equal((await service.status(owner, revoked.jobId)).errorCode, 'offline');
    await machines.update(device.id, { revokedAt: null });
    event = 'rejected';
    const rejected = await start();
    assert.equal((await service.status(owner, rejected.jobId)).errorCode, 'publisher');
    hub.refreshInventory = async () => { throw new Error('offline'); };
    const offline = await start();
    assert.equal(offline.status, 'failed');
    assert.deepEqual(offline.lastSuccessfulAt, same.lastSuccessfulAt);
    assert.equal((await library.detail(owner, id)).name, 'after');
    assert.deepEqual(await library.detail(owner, shared.id), shared);
    await migration.down(runner);
    assert.equal(await runner.hasTable('skill_refresh_jobs'), false);
  } finally {
    await runner.release();
    await db.destroy();
  }
}).catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
