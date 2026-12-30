import { setTimeout as delay } from 'node:timers/promises';
import { volumeReport, VolumeBudgets, VolumeSample } from '../qa-runs/reporting';
import { volumeDispatch, VolumeScope } from './dispatch';

type Profile = {
  revision: string; seed: number; sizes: number[]; concurrency: number; rounds: number;
  budgets: VolumeBudgets;
};
type Stage = 'baseline' | 'load' | 'stress' | 'spike' | 'endurance' | 'constrained' | 'recovery';
type Observation = {
  metrics: { runId: string; memory: number; storage: number; saturated: boolean };
  observer: { runId: string; error: boolean };
  pagination: boolean; search: boolean; persistence: boolean; browser?: boolean;
};
// Only the isolated launcher supplies the application and authorized telemetry adapters.
// The profile cannot provide a destination, credentials, or provider binding.
type Context = VolumeScope & {
  journey(input: {
    stage: Stage; size: number; hotRows: number; seed: number; index: number;
    row: (offset: number) => { id: number; hot: boolean }; probe: boolean; signal: AbortSignal; provider: () => Promise<void>;
  }): Promise<Observation>;
  cleanup(): Promise<boolean>;
};

export async function runVolume(input: Profile, context: Context) {
  const { revision, seed, sizes, concurrency, rounds, budgets } = structuredClone(input);
  const positive = (n: number) => Number.isSafeInteger(n) && n > 0;
  if (!Number.isSafeInteger(seed) || seed < 0 || !positive(concurrency) || !positive(rounds) ||
      !Array.isArray(sizes) || !sizes.length || sizes.length > 100 || !sizes.every(n => positive(n) && Number.isSafeInteger(seed + n)))
    throw Error('Invalid volume profile');
  const limits = { ...context.limits };
  const gate = volumeDispatch({ ...context, limits }, revision);
  const { signal, stop } = gate;
  const stages: [Stage, number, number][] = [
    ['baseline', 1, 1], ['load', concurrency, 1], ['stress', concurrency + 1, 1],
    ['endurance', concurrency, rounds], ['constrained', 1, 1],
    ['spike', concurrency * 2, 1], ['recovery', 1, 1],
  ];
  // Even a stalled adapter cannot hold the scheduler beyond the approved deadline.
  // Adapters must honor the same signal to release their in-flight operations.
  const stopped = new Promise<undefined>(resolve => {
    signal.addEventListener('abort', () => resolve(undefined), { once: true });
  });
  const results = [];
  let cleaned = false;
  const started = performance.now();
  try {
    for (const size of sizes) {
      if (!gate.allowed()) break;
      const samples: VolumeSample[] = [];
      const distribution = { size, hotRows: Math.floor(size * .8), seed };
      const schedule = [];
      const start = performance.now();
      let recoveryMs: number | undefined;
      for (const [stage, workers, repeats] of stages) {
        if (!gate.allowed()) break;
        const from = samples.length;
        const since = performance.now();
        for (let round = 0; round < repeats && gate.reserve(workers, size); round++) {
          await Promise.all(Array.from({ length: workers }, async (_, index) => {
            if (!gate.allowed()) return;
            const probe = round === 0 && index === 0;
            const before = performance.now();
            try {
              const response = await Promise.race([stopped, context.journey({
                ...distribution, stage, index, probe, signal,
                row: offset => ({ id: seed + offset, hot: offset < distribution.hotRows }),
                provider: () => delay(stage === 'spike' ? 8 : 0, undefined, { signal }),
              })]);
              const latencyMs = performance.now() - before;
              if (!gate.allowed() || !response) return;
              const { metrics, observer, pagination, search, persistence, browser } = response;
              if (metrics?.runId !== context.runId || observer?.runId !== context.runId ||
                  ![metrics.memory, metrics.storage].every(n => Number.isFinite(n) && n >= 0) ||
                  ![metrics.saturated, observer.error, pagination, search, persistence, ...(probe ? [browser] : [])]
                    .every(b => typeof b === 'boolean')) return stop('missing-evidence');
              samples.push({ latencyMs, memory: metrics.memory, storage: metrics.storage, error: observer.error,
                correct: pagination && search && persistence && (!probe || browser === true) });
              if (metrics.saturated || metrics.memory > limits.memory || metrics.storage > limits.storage)
                stop('saturation');
            } catch {
              stop('journey-interrupted');
            }
          }));
        }
        const durationMs = performance.now() - since;
        const count = samples.length - from;
        schedule.push({ stage, workers, count, durationMs });
        if (stage === 'recovery' && count && samples[from].correct && !samples[from].error)
          recoveryMs = durationMs;
      }
      results.push({ ...distribution, schedule, ...volumeReport(samples, performance.now() - start, recoveryMs, budgets) });
    }
  } finally {
    gate.allowed();
    gate.close();
    try {
      cleaned = await context.cleanup() === true;
    } catch {
      stop('cleanup-failed');
    }
  }
  if (context.signal.aborted) stop('cancelled');
  const verdict = results.some(r => r.verdict === 'failed') ? 'failed'
    : signal.aborted || !cleaned || results.some(r => r.verdict !== 'passed') ? 'inconclusive' : 'passed';
  return { build: context.build, runId: context.runId, revision, results, verdict,
    durationMs: performance.now() - started, cleaned, stop: signal.reason };
}
