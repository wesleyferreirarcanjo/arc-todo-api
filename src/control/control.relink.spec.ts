import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import type { DataSource, EntityManager, Repository } from 'typeorm';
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

type HasId = { id: string };

function createMemoryRepo<T extends HasId>(store: T[]): Repository<T> {
  const matches = (row: T, where: Record<string, unknown>) =>
    Object.entries(where).every(
      ([k, v]) => (row as unknown as Record<string, unknown>)[k] === v,
    );

  return {
    create(partial: Partial<T>): T {
      return { id: randomUUID(), ...partial } as T;
    },
    async save(entity: T): Promise<T> {
      const idx = store.findIndex((r) => r.id === entity.id);
      const saved = { ...entity };
      if (idx >= 0) {
        store[idx] = saved;
      } else {
        store.push(saved);
      }
      return saved;
    },
    async findOne(options: { where?: Record<string, unknown> }): Promise<T | null> {
      const where = options?.where ?? {};
      const found = store.find((r) => matches(r, where));
      return found ? { ...found } : null;
    },
  } as unknown as Repository<T>;
}

function createHarness() {
  const machinesStore: Machine[] = [];
  const sessionsStore: MachineConnectSession[] = [];
  const machinesRepo = createMemoryRepo(machinesStore);
  const connectSessionsRepo = createMemoryRepo(sessionsStore);

  const pushed: Array<{ machineId: string; on: boolean }> = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    if (init?.body && typeof init.body === 'string') {
      pushed.push(JSON.parse(init.body) as { machineId: string; on: boolean });
    }
    return new Response(null, { status: 204 });
  }) as typeof fetch;

  const config = {
    get: (key: string) => {
      if (key === 'ARC_CONTROL_URL') return 'http://relay.test';
      if (key === 'ARC_CONTROL_INTERNAL_TOKEN') return 'x'.repeat(32);
      return undefined;
    },
  } as unknown as ConfigService;

  const manager = {
    getRepository(entity: unknown) {
      if (entity === Machine) return machinesRepo;
      if (entity === MachineConnectSession) return connectSessionsRepo;
      throw new Error(`Unexpected repository: ${String(entity)}`);
    },
  } as unknown as EntityManager;

  const dataSource = {
    transaction: async <T>(fn: (m: EntityManager) => Promise<T>) => fn(manager),
  } as unknown as DataSource;

  const service = new ControlService(
    config,
    {} as UsersService,
    {} as DevicesService,
    machinesRepo,
    connectSessionsRepo,
    {} as Repository<ControlSession>,
    {} as Repository<ControlToolCall>,
    {} as Repository<TokenUsage>,
    dataSource,
  );

  async function connectPc(opts: {
    userId: string;
    installId?: string;
    name?: string;
  }) {
    const verifier = `verifier_${randomUUID().replace(/-/g, '')}_${'a'.repeat(16)}`;
    const state = `state_${randomUUID().replace(/-/g, '')}`;
    const { callbackUrl } = await service.authorizeMachineConnect(opts.userId, {
      state,
      codeChallenge: pkceChallenge(verifier),
      name: opts.name,
      installId: opts.installId,
    });
    const code = new URL(callbackUrl).searchParams.get('code');
    assert.ok(code, 'callbackUrl contains code');
    return service.exchangeMachineConnectCode({
      code,
      codeVerifier: verifier,
    });
  }

  return {
    service,
    machinesStore,
    pushed,
    connectPc,
    restore: () => {
      globalThis.fetch = originalFetch;
    },
  };
}

async function assertThrowsCode(fn: () => Promise<unknown>, expectedCode: string) {
  let caught: unknown;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }
  assert.ok(
    caught instanceof AppHttpException,
    `expected AppHttpException, got ${String(caught)}`,
  );
  assert.equal(caught.appCode, expectedCode);
}

async function runTests() {
  const h = createHarness();
  try {
    const ownerA = randomUUID();
    const ownerB = randomUUID();
    const installId = randomUUID();

    // 1. Two token exchanges for same owner + same installId -> relinked: true, same machineId, count stays 1, first token rejected
    const first = await h.connectPc({
      userId: ownerA,
      installId,
      name: 'WESLEY',
    });
    assert.equal(first.relinked, false);
    assert.equal(first.name, 'WESLEY');
    assert.equal(
      h.machinesStore.filter((m) => m.ownerUserId === ownerA).length,
      1,
    );

    const second = await h.connectPc({
      userId: ownerA,
      installId,
      name: 'WESLEY',
    });
    assert.equal(second.relinked, true);
    assert.equal(second.machineId, first.machineId);
    assert.notEqual(second.machineToken, first.machineToken);
    assert.equal(
      h.machinesStore.filter((m) => m.ownerUserId === ownerA).length,
      1,
    );

    await assertThrowsCode(
      () => h.service.authenticateMachine({ machineToken: first.machineToken }),
      APP_ERRORS.CONTROL_TOKEN_INVALID.code,
    );
    const authSecond = await h.service.authenticateMachine({
      machineToken: second.machineToken,
    });
    assert.equal(authSecond.machineId, first.machineId);
    assert.equal(authSecond.revoked, false);

    // 2. Non-revoked row keeps remoteEnabled === true across re-link, and preserves existing name if omitted
    const row = h.machinesStore.find((m) => m.id === first.machineId)!;
    row.remoteEnabled = true;

    const third = await h.connectPc({
      userId: ownerA,
      installId,
    });
    assert.equal(third.relinked, true);
    assert.equal(third.machineId, first.machineId);
    assert.equal(third.name, 'WESLEY');
    assert.equal(
      h.machinesStore.find((m) => m.id === first.machineId)!.remoteEnabled,
      true,
    );

    // 3. Revoked row re-links with revokedAt = null and remoteEnabled === false
    const rowBeforeRevoke = h.machinesStore.find((m) => m.id === first.machineId)!;
    rowBeforeRevoke.revokedAt = new Date();
    rowBeforeRevoke.remoteEnabled = true;

    const fourth = await h.connectPc({
      userId: ownerA,
      installId,
      name: 'WESLEY-2',
    });
    assert.equal(fourth.relinked, true);
    assert.equal(fourth.machineId, first.machineId);
    assert.equal(fourth.name, 'WESLEY-2');
    const rowAfterRelink = h.machinesStore.find((m) => m.id === first.machineId)!;
    assert.equal(rowAfterRelink.revokedAt, null);
    assert.equal(rowAfterRelink.remoteEnabled, false);

    // Different owner with same installId creates a separate row
    const otherOwner = await h.connectPc({
      userId: ownerB,
      installId,
      name: 'OTHER',
    });
    assert.equal(otherOwner.relinked, false);
    assert.notEqual(otherOwner.machineId, first.machineId);

    // Missing installId creates a new row (backward compatibility)
    const noInstall = await h.connectPc({
      userId: ownerA,
      name: 'OLD-TRAY',
    });
    assert.equal(noInstall.relinked, false);
    assert.notEqual(noInstall.machineId, first.machineId);

    // 4. setRemoteFromMachine sets remoteEnabled, pushes to relay, changes no other column
    const before = { ...h.machinesStore.find((m) => m.id === first.machineId)! };
    h.pushed.length = 0;
    const toggledOn = await h.service.setRemoteFromMachine(
      fourth.machineToken,
      true,
    );
    assert.deepEqual(toggledOn, {
      machineId: first.machineId,
      remoteEnabled: true,
    });
    const after = h.machinesStore.find((m) => m.id === first.machineId)!;
    assert.equal(after.remoteEnabled, true);
    assert.equal(after.name, before.name);
    assert.equal(after.lastSeenAt, before.lastSeenAt);
    assert.equal(after.paused, before.paused);
    assert.equal(after.revokedAt, before.revokedAt);
    assert.equal(after.tokenHash, before.tokenHash);
    assert.equal(after.sourceId, before.sourceId);
    assert.deepEqual(h.pushed, [{ machineId: first.machineId, on: true }]);

    // 5. Revoked or unknown token throws CONTROL_TOKEN_INVALID
    await assertThrowsCode(
      () => h.service.setRemoteFromMachine('amt_unknown_token', true),
      APP_ERRORS.CONTROL_TOKEN_INVALID.code,
    );
    after.revokedAt = new Date();
    await assertThrowsCode(
      () => h.service.setRemoteFromMachine(fourth.machineToken, false),
      APP_ERRORS.CONTROL_TOKEN_INVALID.code,
    );
    assert.equal(
      h.machinesStore.find((m) => m.id === first.machineId)!.remoteEnabled,
      true,
    );

    console.log('control relink & remote tests passed');
  } finally {
    h.restore();
  }
}

if (require.main === module) {
  runTests().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
