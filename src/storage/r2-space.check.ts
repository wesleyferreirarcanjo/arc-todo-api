import assert from 'node:assert/strict';
import { MinioStorageService } from './minio-storage.service';

/** Many design uploads at once must not block the database pool, exceed the R2 cap, or stop after a failure. */
async function main() {
  const size = 10;
  let free = size;
  let most = 0;
  let used = 0;
  const queue: (() => void)[] = [];
  const withConnection = async <T>(work: () => Promise<T>): Promise<T> => {
    if (free) free--;
    else await new Promise<void>((resolve) => queue.push(resolve));
    most = Math.max(most, size - free);
    try {
      await new Promise((resolve) => setImmediate(resolve));
      return await work();
    } finally {
      const next = queue.shift();
      if (next) next();
      else free++;
    }
  };
  const query = async (sql: string) => [{ total: sql.includes('project_design_assets') ? used : 0 }];
  const storage = new MinioStorageService(
    null as never,
    {
      transaction: (work: (tx: unknown) => Promise<unknown>) => withConnection(() => work({ query })),
      manager: { query: (sql: string) => withConnection(() => query(sql)) },
    } as never,
  );
  await assert.rejects(storage.withR2Space(1, async () => undefined), 'refused without R2');
  storage.isR2Configured = () => true;

  const add = (bytes: number) => storage.withR2Space(bytes, async () => void (used += bytes));
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('Uploads blocked each other')), 2000);
  });
  await Promise.race([Promise.all(Array.from({ length: size * 3 }, () => add(1))), late]);
  clearTimeout(timer);
  assert.equal(used, size * 3);
  assert.equal(most, 1, 'waiting uploads hold no connection');

  await assert.rejects(storage.withR2Space(1, async () => { throw new Error('down'); }), /down/);
  used = 9_899_999_990;
  const results = await Promise.allSettled([add(6), add(6)]);
  assert.deepEqual(results.map((r) => r.status), ['fulfilled', 'rejected'], 'the cap holds under concurrency');
  await storage.withR2Space(100, async () => undefined, 100);
  console.log('r2 space: ok');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
