import { strict as assert } from 'node:assert';
import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { Events } from './events';

async function check() {
  const layout = { key: 'a'.repeat(64), digest: 'b'.repeat(64), baselineRevision: 2, findings: ['clipped'] };
  let admin = false;
  const tx = {
    findOne: async () => ({}),
    findOneBy: async () => ({ data: { layout, outcome: 'passed', after: 'frame' } }),
    query: async (_sql: string, values: unknown[]) => {
      assert.deepEqual(values, ['p', layout.key, 3, 'r', 'frame', layout.digest, 'u', 2]);
      return [{ revision: 3 }];
    },
  };
  const service = new Events(
    { transaction: (fn: (db: typeof tx) => unknown) => fn(tx) } as never,
    { assertProjectAccess: async () => ({}), assertAdmin: async () => {
      if (!admin) throw new ForbiddenException();
    } } as never,
    {} as never,
  );
  const approve = (revision = 2) => service.approveBaseline('p', 'u', 'r', 1, revision);
  await assert.rejects(approve(), ForbiddenException);
  await assert.rejects(service.savePreset('p', 'u', { widths: [320], discover: false }), ForbiddenException);
  admin = true;
  await assert.rejects(approve(), BadRequestException);
  layout.findings = [];
  await assert.rejects(approve(1), ConflictException);
  assert.deepEqual(await approve(), { revision: 3 });
}

if (require.main === module) void check();
