import assert from 'node:assert/strict';
import { Events } from './events';

/**
 * The map loads many pictures at once. Holding one database connection while waiting for
 * a second lets a full pool block itself forever, so access is checked before the transaction.
 */
async function main() {
  const picture = '00000000-0000-4000-8000-000000000000';
  const size = 10;
  let free = size;
  const queue: (() => void)[] = [];
  const withConnection = async <T>(work: () => Promise<T>): Promise<T> => {
    if (free) free--;
    else await new Promise<void>((resolve) => queue.push(resolve));
    try {
      await new Promise((resolve) => setImmediate(resolve));
      return await work();
    } finally {
      const next = queue.shift();
      if (next) next();
      else free++;
    }
  };

  let denied = false;
  let served = 0;
  const run = { id: 'run', createdAt: new Date(), active: false, state: { branches: [], lastSeq: 0 } };
  const tx = { findOne: async () => run, find: async () => [] };
  const events = new Events(
    { transaction: (work: (t: unknown) => Promise<unknown>) => withConnection(() => work(tx)) } as never,
    {
      assertProjectAccess: () => withConnection(async () => {
        if (denied) throw new Error('denied');
      }),
    } as never,
    { get: () => withConnection(async () => void served++) } as never,
  );

  const settled = async (work: () => Promise<unknown>) => {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Requests blocked each other')), 2000);
    });
    try {
      await Promise.race([Promise.all(Array.from({ length: size * 3 }, work)), late]);
    } finally {
      clearTimeout(timer);
    }
  };
  await settled(() => events.artifact('project', 'user', 'run', picture));
  assert.equal(served, size * 3);
  await settled(() => events.read('project', 'user', 'run', 0));

  denied = true;
  await assert.rejects(events.artifact('project', 'user', 'run', picture), /denied/);
  await assert.rejects(events.read('project', 'user', 'run', 0), /denied/);
  assert.equal(served, size * 3);
  console.log('events connections: ok');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
