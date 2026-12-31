import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { isUUID } from 'class-validator';
import { randomUUID } from 'node:crypto';
import { DataSource, EntityManager, In } from 'typeorm';
import { Machine } from '../control/machine.entity';
import { machineStatus } from '../control/machine-token.util';
import { DeviceControlService } from '../device-control/device-control.service';
import { RefreshJob } from './refresh-job.entity';

const pending = () => In<RefreshJob['status']>(['queued', 'running']);

function response(job: RefreshJob) {
  return {
    jobId: job.id, status: job.status, lastSuccessfulAt: job.lastSuccessfulAt,
    unavailableSources: job.unavailableSources, errorCode: job.errorCode,
  };
}

@Injectable()
export class RefreshService {
  constructor(private readonly db: DataSource, private readonly hub: DeviceControlService) {}

  private async eligible(manager: EntityManager, ownerUserId: string, id?: string) {
    const rows = await manager.getRepository(Machine).createQueryBuilder('m')
      .where({ ownerUserId, kind: 'ide', ...(id ? { id } : {}) })
      .andWhere("NOT EXISTS (SELECT 1 FROM machines alt WHERE alt.kind = 'ide' AND alt.source_id = m.source_id AND alt.id <> m.id)")
      .setLock('pessimistic_read')
      .getMany();
    return rows.filter(row => row.sourceId && /^[a-zA-Z0-9_-]{1,128}$/.test(row.sourceId)
      && !row.revokedAt && row.remoteEnabled && row.consentMode !== 'off'
      && machineStatus(row, Date.now()) === 'online');
  }

  async devices(ownerId: string) {
    const rows = await this.db.transaction(manager => this.eligible(manager, ownerId));
    return rows.map(({ id, name }) => ({ id, name }));
  }

  async start(ownerId: string, body: Record<string, unknown>) {
    if (!body || Object.keys(body).length !== 2 || !isUUID(body.deviceId as string)
      || !isUUID(body.requestId as string, '4')) throw new BadRequestException();
    const { deviceId, requestId } = body as { deviceId: string; requestId: string };
    const { job, fresh } = await this.db.transaction(async manager => {
      await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['skill-refresh:' + ownerId]);
      const [device] = await this.eligible(manager, ownerId, deviceId);
      if (!device) throw new NotFoundException();
      const jobs = manager.getRepository(RefreshJob);
      const existing = await jobs.findOneBy({ ownerId, requestId });
      if (existing) {
        if (existing.deviceId !== deviceId) throw new BadRequestException();
        return { job: existing, fresh: false };
      }
      const active = await jobs.findOne({ where: { ownerId, deviceId, status: pending() }, lock: { mode: 'pessimistic_write' } });
      if (active && active.expiresAt.getTime() > Date.now()) return { job: active, fresh: false };
      if (active) await jobs.update(active.id, { status: 'failed', errorCode: 'timeout' });
      // The browser's idempotency key cannot stand in for a signed host delivery.
      const job = await jobs.save(jobs.create({
        ownerId, requestId, deviceId, sourceId: device.sourceId!, ticket: randomUUID(),
        status: 'queued', expiresAt: new Date(Date.now() + 120000),
      }));
      return { job, fresh: true };
    });
    if (fresh) {
      const jobs = this.db.getRepository(RefreshJob);
      try {
        const command = await this.hub.refreshInventory(job.sourceId, job.ticket, ownerId) as { id: string };
        if (!command?.id) throw new Error('Missing command receipt');
        await jobs.update({ id: job.id, status: pending() }, { commandId: command.id });
      } catch {
        await jobs.update({ id: job.id, status: pending() }, { status: 'failed', errorCode: 'unavailable' });
        return this.status(ownerId, job.id);
      }
    }
    return response(job);
  }

  async status(ownerId: string, id: string) {
    if (!isUUID(id)) throw new BadRequestException();
    const jobs = this.db.getRepository(RefreshJob);
    const job = await jobs.findOneBy({ id, ownerId });
    if (!job) throw new NotFoundException();
    if (job.status !== 'queued' && job.status !== 'running') return response(job);
    const [device] = await this.db.transaction(manager => this.eligible(manager, ownerId, job.deviceId));
    let errorCode = job.expiresAt.getTime() <= Date.now() ? 'timeout'
      : device?.sourceId !== job.sourceId ? 'offline' : null;
    if (!errorCode && job.commandId) {
      try {
        const audit = await this.hub.audit(job.sourceId) as { commandId: string; event: string }[];
        const events = audit.filter(row => row.commandId === job.commandId);
        if (events.some(row => row.event === 'rejected')) errorCode = 'publisher';
        else if (events.some(row => row.event === 'delivered')) {
          await jobs.update({ id, status: 'queued' }, { status: 'running' });
        }
      } catch {
        // A transient audit failure tells us nothing about the pending snapshot.
        return response(job);
      }
    }
    if (errorCode) await jobs.update({ id, status: pending() }, { status: 'failed', errorCode });
    return response(await jobs.findOneByOrFail({ id, ownerId }));
  }

  async completeSnapshot(manager: EntityManager, ownerId: string,
    snapshot: { sourceId: string; requestId?: string },
    result: { partial: boolean; lastSuccessfulAt: Date | string | null; unavailableSources: string[] }) {
    if (!snapshot.requestId) throw new NotFoundException();
    const jobs = manager.getRepository(RefreshJob);
    const job = await jobs.findOne({
      where: { ownerId, ticket: snapshot.requestId, sourceId: snapshot.sourceId, status: pending() },
      lock: { mode: 'pessimistic_write' },
    });
    if (!job) throw new NotFoundException();
    const [device] = await this.eligible(manager, ownerId, job.deviceId);
    if (device?.sourceId !== job.sourceId || job.expiresAt.getTime() <= Date.now()) throw new NotFoundException();
    await jobs.update(job.id, {
      status: result.partial ? 'partial' : 'succeeded', unavailableSources: result.unavailableSources,
      lastSuccessfulAt: result.lastSuccessfulAt ? new Date(result.lastSuccessfulAt) : null,
    });
  }
}
