// Run against a disposable local PostgreSQL database with PGPORT set.
const assert = require('node:assert/strict');
const { DataSource } = require('typeorm');
const { dispatch } = require('../dist/qa-runs/clef-eligibility');
const { QaClefEligibility1790902112000 } = require('../dist/migrations/1790902112000-QaClefEligibility');
const { QaClefDaily1790902113000 } = require('../dist/migrations/1790902113000-QaClefDaily');

async function check() {
  assert(process.env.PGPORT);
  const db = await new DataSource({
    type: 'postgres', host: '127.0.0.1', port: Number(process.env.PGPORT),
    username: 'postgres', database: 'postgres',
  }).initialize();
  const schema = 'clef_test_' + process.pid;
  await db.query('CREATE SCHEMA ' + schema);
  try {
    const scoped = { query: (sql, args) => db.query(sql.replaceAll('qa_clef_', schema + '.qa_clef_'), args) };
    await new QaClefEligibility1790902112000().up(scoped);
    await new QaClefDaily1790902113000().up(scoped);
    const pool = ['2', '4', '5', '6'].map(token => ({ accountId: token.repeat(32), token }));
    const model = '@cf/cloudflare/clef-flash';
    const run = () => dispatch(pool, model, '{}', scoped);
    const posts = [];
    let status = 200, usage = 827;
    const started = Promise.withResolvers(), release = Promise.withResolvers();
    global.fetch = async (url, options) => {
      const slot = options.headers.Authorization.slice(-1);
      if (options.method === 'POST') {
        posts.push(slot);
        started.resolve();
        await release.promise;
        if (status === 500) throw Error('lost response');
        return Response.json({ success: true, result: { model, usage: { input_tokens: usage } } }, { status });
      }
      if (slot === '2') throw Error('offline');
      if (url.endsWith('/verify')) return Response.json({
        success: true, result: { status: 'active', expires_on: slot === '4' ? '2020-01-01' : null },
      });
      return Response.json({
        success: true, result_info: { page: 1, total_pages: 1, count: 1, total_count: 1, next_page: false },
        result: [{ state: 'Provisioned', price: slot === '5' ? 5 : 0,
          rate_plan: { id: 'free', public_name: 'Workers Free' } }],
      });
    };
    const daily = async () => (await scoped.query('SELECT * FROM qa_clef_daily ORDER BY day DESC'))[0];
    const first = run();
    await started.promise;
    await Promise.all([run(), run()]);
    release.resolve();
    await first;
    assert.deepEqual(posts, ['6']);
    assert.equal((await daily()).neurons, 3);
    usage = undefined;
    await run();
    assert.equal((await daily()).neurons, 88);
    await scoped.query('UPDATE qa_clef_daily SET neurons=9916');
    await run();
    assert.equal(posts.length, 2);
    await scoped.query('UPDATE qa_clef_daily SET day=day-1');
    status = 429;
    await run();
    await run();
    assert.equal(posts.length, 3, 'quota blocks all accounts');
    assert.equal((await daily()).neurons, 10000);
    await scoped.query('TRUNCATE qa_clef_eligibility, qa_clef_daily');
    status = 500;
    await assert.rejects(run(), /lost response/);
    assert.equal(posts.length, 4);
    assert.equal((await daily()).neurons, 85);
    assert.equal((await daily()).busy, false);
  } finally {
    await db.query('DROP SCHEMA ' + schema + ' CASCADE');
    await db.destroy();
  }
}
check().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
