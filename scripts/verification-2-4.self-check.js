const assert = require('node:assert/strict');
const { volumeReport } = require('../dist/qa-runs/reporting');
const budgets = { p95Ms: 20, p99Ms: 30, errorRate: 0, memoryGrowth: 10, recoveryMs: 50, minRps: 1 };
const sample = { latencyMs: 40, correct: true, error: false, memory: 4, storage: 3 };
assert.equal(volumeReport([sample], 40, 40, budgets).verdict, 'failed');
assert.equal(volumeReport([], 40, 40, budgets).verdict, 'inconclusive');

const { runVolume } = require('../dist/qa-worker/volume-profile');
const profile = { revision: 'r1', seed: 3, sizes: [10, 50], concurrency: 2, rounds: 2, budgets };
const limits = { workers: 4, durationMs: 5000, requests: 100, storage: 100, cost: 100, memory: 50 };
async function check() {
  const cancel = new AbortController();
  let calls = 0;
  const context = {
    kind: 'test', isolated: true, synthetic: true, build: 'v1', runId: 'local', revision: 'r1',
    limits, signal: cancel.signal, cleanup: async () => true,
    async journey() { calls++; cancel.abort(); },
  };
  assert.equal((await runVolume(profile, context)).stop, 'cancelled');
  assert.equal(calls, 1);
  const generous = { ...profile, budgets: { ...budgets, p95Ms: 1000, p99Ms: 1000, recoveryMs: 1000 } };
  const stores = new Map();
  let active = 0, peak = 0, probes = 0;
  const local = { ...context, signal: new AbortController().signal,
    async journey({ size, hotRows, seed, stage, provider, probe, index, row }) {
      calls++;
      if (!stores.has(size)) {
        const rows = Array.from({ length: size }, (_, id) => row(id));
        stores.set(size, JSON.stringify(rows));
      }
      active++;
      peak = Math.max(peak, active);
      await provider();
      active--;
      const rows = JSON.parse(stores.get(size));
      const page = rows.slice(index, index + 3);
      if (probe) probes++;
      return {
        metrics: { runId: 'local', memory: stage === 'constrained' ? 4 : 8, storage: rows.length, saturated: false },
        observer: { runId: 'local', error: false },
        pagination: page.length === 3 && page[0].id === seed + index,
        search: rows.filter(r => r.hot).length === hotRows,
        persistence: rows.length === size && rows.at(-1).id === size + seed - 1,
        browser: probe && page.some(r => r.hot),
      };
    },
    async cleanup() { stores.clear(); return true; },
  };
  const run = overrides => runVolume(generous, { ...local, ...overrides });
  const report = await run();
  assert.equal(report.verdict, 'passed');
  assert.equal(report.results.length, 2);
  assert.equal(report.results[0].count, 16);
  assert.equal(report.results[0].schedule.at(-1).stage, 'recovery');
  assert.equal(report.results[0].storagePeak, 10);
  assert.equal(peak, 4);
  assert.equal(probes, 14);
  assert.equal(stores.size, 0);
  assert.equal((await run({ cleanup: async () => false })).verdict, 'inconclusive');
  assert.equal((await runVolume({ ...generous, budgets: {} }, local)).verdict, 'inconclusive');
  assert.equal((await run({ journey: async () => ({}) })).verdict, 'inconclusive');
  assert.equal((await run({ journey: async args => ({ ...await local.journey(args),
    persistence: args.stage !== 'recovery' }) })).verdict, 'failed');
  for (const cap of [{ workers: 1 }, { requests: 1 }, { cost: 1 }, { storage: 9 }, { memory: 1 }]) {
    calls = 0;
    const stopped = await run({ limits: { ...limits, ...cap } });
    assert.ok(['capacity', 'saturation'].includes(stopped.stop));
    assert.ok(calls <= 1 && stopped.cleaned);
    assert.notEqual(stopped.verdict, 'passed');
  }
  const stalled = await run({ limits: { ...limits, durationMs: 15 }, journey: () => new Promise(() => {}) });
  assert.equal(stalled.stop, 'duration');
  assert.equal(stalled.cleaned, true);
  await assert.rejects(run({ kind: 'production' }), /denied/);
  await assert.rejects(run({ limits: { ...limits, workers: 9 } }), /denied/);
  await assert.rejects(run({ revision: 'other' }), /denied/);
}
check().catch(error => { console.error(error); process.exitCode = 1; });
