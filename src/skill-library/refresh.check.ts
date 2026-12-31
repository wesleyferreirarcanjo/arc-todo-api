import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DataSource, DataSourceOptions } from 'typeorm';
import { Machine } from '../control/machine.entity';
import { entities } from '../database/database.config';
import { SkillRefresh1790902145000 } from '../migrations/1790902145000-SkillRefresh';
import { RefreshJob } from './refresh-job.entity';
import { RefreshService } from './refresh.service';
import { DeviceControlService } from '../device-control/device-control.service';

const { withCluster } = require('../../scripts/pg-cluster');

withCluster(async (options: DataSourceOptions) => {
  const db = await new DataSource({ ...options, entities, synchronize: true }).initialize();
  const migration = new SkillRefresh1790902145000();
  const runner = db.createQueryRunner();
  const calls: string[] = [];
  const hub = {
    async refreshInventory(source: string, requestId: string, caller: string) {
      assert.equal(source, sourceId);
      assert.equal(caller, owner);
      calls.push(requestId);
      return { id: 'command' };
    },
    async audit() { return []; },
  };
  const service = new RefreshService(db, hub as unknown as DeviceControlService);
  const owner = randomUUID(), other = randomUUID(), sourceId = randomUUID();
  try {
    await migration.down(runner);
    await migration.up(runner);
    const machines = db.getRepository(Machine);
    const device = await machines.save({ ownerUserId: owner, name: 'test', kind: 'ide', tokenHash: 'test',
      sourceId, lastSeenAt: new Date(), remoteEnabled: true });
    const request = { deviceId: device.id, requestId: randomUUID() };
    await assert.rejects(service.start(other, request));
    await assert.rejects(service.start(owner, { ...request, command: 'run' }));
    for (const invalid of [{ revokedAt: new Date() }, { paused: true }, { remoteEnabled: false }, { lastSeenAt: new Date(0) }]) {
      await machines.update(device.id, { revokedAt: null, paused: false, remoteEnabled: true, lastSeenAt: new Date(), ...invalid });
      await assert.rejects(service.start(owner, request));
    }
    assert.equal(calls.length, 0);
    await machines.update(device.id, { lastSeenAt: new Date() });
    const [first, duplicate] = await Promise.all([service.start(owner, request), service.start(owner, request)]);
    assert.equal(first.jobId, duplicate.jobId);
    assert.equal(calls.length, 1);
    assert.notEqual(calls[0], request.requestId);
    await assert.rejects(service.status(other, first.jobId));
    const finish = (user: string, source: string, requestId = calls[0]) => db.transaction(manager =>
      service.completeSnapshot(manager, user, { requestId, sourceId: source },
        { partial: true, lastSuccessfulAt: null, unavailableSources: ['tools'] }));
    await assert.rejects(finish(other, sourceId));
    await assert.rejects(finish(owner, 'wrong'));
    await assert.rejects(finish(owner, sourceId, request.requestId));
    await finish(owner, sourceId);
    await assert.rejects(finish(owner, sourceId));
    const result = await service.status(owner, first.jobId);
    assert.equal(result.status, 'partial');
    assert.deepEqual(result.unavailableSources, ['tools']);
    const retry = await service.start(owner, { ...request, requestId: randomUUID() });
    await db.getRepository(RefreshJob).update(retry.jobId, { expiresAt: new Date(0) });
    await assert.rejects(finish(owner, sourceId, calls[1]));
    assert.equal((await service.status(owner, retry.jobId)).status, 'failed');
    hub.refreshInventory = async () => { throw new Error('offline'); };
    assert.equal((await service.start(owner, { ...request, requestId: randomUUID() })).status, 'failed');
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
