import { randomUUID } from 'crypto';
import type { ConfigService } from '@nestjs/config';
import type { DataSource, Repository } from 'typeorm';
import { pkceChallenge } from '../auth/desktop-auth.util';
import type { DevicesService } from '../devices/devices.service';
import { APP_ERRORS, AppHttpException } from '../errors/app-errors';
import type { UsersService } from '../users/users.service';
import type { ControlSession } from './control-session.entity';
import type { ControlToolCall } from './control-tool-call.entity';
import { ControlService } from './control.service';
import { MachineConnectSession } from './machine-connect-session.entity';
import { Machine } from './machine.entity';
import type { TokenUsage } from './token-usage.entity';

function assert(cond: boolean, message: string): void {
  if (!cond) throw new Error(message);
}

async function run(): Promise<void> {
  const sessionStore = new Map<string, MachineConnectSession>();
  const machineStore = new Map<string, Machine>();

  const connectSessions = {
    create: (data: Partial<MachineConnectSession>) =>
      ({
        id: data.id ?? randomUUID(),
        createdAt: data.createdAt ?? new Date(),
        ...data,
      }) as MachineConnectSession,
    save: async (row: MachineConnectSession) => {
      if (!row.id) row.id = randomUUID();
      if (!row.createdAt) row.createdAt = new Date();
      sessionStore.set(row.id, row);
      return row;
    },
    findOne: async (opts: { where: Partial<MachineConnectSession> }) => {
      for (const row of sessionStore.values()) {
        if (opts.where.id && row.id === opts.where.id) return row;
        if (opts.where.codeHash && row.codeHash === opts.where.codeHash) {
          return row;
        }
      }
      return null;
    },
  };

  const machines = {
    create: (data: Partial<Machine>) =>
      ({
        id: data.id ?? randomUUID(),
        createdAt: data.createdAt ?? new Date(),
        updatedAt: data.updatedAt ?? new Date(),
        lastSeenAt: data.lastSeenAt ?? null,
        revokedAt: data.revokedAt ?? null,
        sourceId: data.sourceId ?? null,
        ...data,
      }) as Machine,
    save: async (row: Machine) => {
      if (!row.id) row.id = randomUUID();
      if (!row.createdAt) row.createdAt = new Date();
      machineStore.set(row.id, row);
      return row;
    },
    findOne: async (opts: { where: Partial<Machine> }) => {
      for (const row of machineStore.values()) {
        if (opts.where.id && row.id === opts.where.id) return row;
      }
      return null;
    },
  };

  const manager = {
    getRepository: (entity: unknown) => {
      if (entity === MachineConnectSession) return connectSessions;
      if (entity === Machine) return machines;
      throw new Error(`Unexpected repository: ${String(entity)}`);
    },
  };

  const dataSource = {
    transaction: async <T>(fn: (mgr: typeof manager) => Promise<T>) =>
      fn(manager),
  };

  const service = new ControlService(
    {} as ConfigService,
    {} as UsersService,
    {} as DevicesService,
    machines as unknown as Repository<Machine>,
    connectSessions as unknown as Repository<MachineConnectSession>,
    {} as Repository<ControlSession>,
    {} as Repository<ControlToolCall>,
    {} as Repository<TokenUsage>,
    dataSource as unknown as DataSource,
  );

  const ownerId = randomUUID();
  const otherId = randomUUID();
  const verifier = 'v'.repeat(48);
  const state = 'state-value-0123456789';

  const auth = await service.authorizeMachineConnect(ownerId, {
    state,
    codeChallenge: pkceChallenge(verifier),
    name: 'WESLEY',
  });
  assert(Boolean(auth.sessionId), 'authorize returns sessionId');
  assert(
    auth.callbackUrl.startsWith('arc-windows://connect/callback'),
    'authorize returns callbackUrl',
  );

  const pending = await service.connectStatus(auth.sessionId, ownerId);
  assert(pending.status === 'pending', 'status starts pending');
  assert(pending.machineId === null, 'pending has null machineId');
  assert(pending.name === 'WESLEY', 'pending echoes requested PC name');
  assert(pending.online === false, 'pending is not online');

  let threwOther = false;
  try {
    await service.connectStatus(auth.sessionId, otherId);
  } catch (err) {
    threwOther =
      err instanceof AppHttpException &&
      err.appCode === APP_ERRORS.CONTROL_NOT_FOUND.code;
  }
  assert(threwOther, 'non-owner receives CONTROL_NOT_FOUND');

  let threwBadId = false;
  try {
    await service.connectStatus('not-a-uuid', ownerId);
  } catch (err) {
    threwBadId =
      err instanceof AppHttpException &&
      err.appCode === APP_ERRORS.CONTROL_NOT_FOUND.code;
  }
  assert(threwBadId, 'invalid uuid receives CONTROL_NOT_FOUND');

  const code = new URL(auth.callbackUrl).searchParams.get('code')!;
  const exchanged = await service.exchangeMachineConnectCode({
    code,
    codeVerifier: verifier,
  });

  // Simulate the PC coming online right after token exchange.
  const savedMachine = machineStore.get(exchanged.machineId)!;
  savedMachine.lastSeenAt = new Date();

  const connected = await service.connectStatus(auth.sessionId, ownerId);
  assert(connected.status === 'connected', 'status becomes connected');
  assert(
    connected.machineId === exchanged.machineId,
    'connected returns exchanged machineId',
  );
  assert(connected.name === 'WESLEY', 'connected returns machine name');
  assert(connected.online === true, 'online reflects recent lastSeenAt');
  assert(connected.remoteEnabled === false, 'remoteEnabled defaults false');
  assert(connected.relinked === false, 'new machine is not relinked');

  // Re-linked machine (created before session) sets relinked = true.
  savedMachine.createdAt = new Date(Date.now() - 60_000);
  const relinked = await service.connectStatus(auth.sessionId, ownerId);
  assert(relinked.relinked === true, 'older machine reports relinked=true');

  console.log('control connect status check passed');
}

if (require.main === module) {
  run().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
