const assert = require('node:assert/strict');
const { DevicesService } = require('../dist/devices/devices.service');
const { WINDOWS_IDLE_MS } = require('../dist/devices/device.util');

async function check() {
  const device = { id: 'pc', kind: 'windows', ownerUserId: 'owner', remoteEnabled: true };
  const dto = { deviceId: device.id, callerUserId: device.ownerUserId };
  const active = { id: 'old', machineId: device.id, lastActivityAt: new Date() };
  let writes = 0;
  const sessions = {
    findOne: async () => active,
    update: async (where, changes) => {
      writes++;
      assert.equal(where.id, active.id);
      assert.equal(where.closedAt.type, 'isNull');
      assert.equal(where.lastActivityAt.type, 'lessThan');
      assert.equal(changes.closeReason, 'idle');
      return { affected: Number(active.lastActivityAt < where.lastActivityAt.value) };
    },
    create: row => row,
    save: async () => ({ id: 'new' }),
  };
  const service = new DevicesService(null, null, { findOne: async () => device }, sessions);
  await assert.rejects(service.openSession(dto));
  active.lastActivityAt = new Date(Date.now() - WINDOWS_IDLE_MS - 1000);
  await assert.rejects(service.openSession({ ...dto, callerUserId: 'someone-else' }));
  assert.equal(writes, 0);
  assert.deepEqual(await service.openSession(dto), { sessionId: 'new' });
  assert.equal(writes, 1);
  sessions.update = async () => ({ affected: 0 }); // Racing heartbeat.
  await assert.rejects(service.openSession(dto));
}

check().catch(error => { console.error(error); process.exitCode = 1; });
