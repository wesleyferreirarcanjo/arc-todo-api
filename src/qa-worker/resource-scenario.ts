type Sample = { revision: string; status: number; result: 'accepted' | 'declined' };
type Definition = {
  name: string;
  kind: 'payment' | 'storage' | 'queue' | 'database' | 'job' | 'service';
  endpoint: string;
  revision: string;
  contract: Sample;
};
export type ResourceRun = {
  runId: string;
  branchId: string;
  kind: 'test';
  isolated: true;
  definitions: Definition[];
  approvedEndpoints: string[];
  now: number;
  // Trusted launcher supplies a separately granted, read-only sample capability.
  // The scenario cannot select its URL or supply credentials.
  sandbox?: {
    runId: string; branchId: string; name: string; endpoint: string;
    trigger: 'on-demand' | 'approved-schedule';
    sample(): Promise<Sample>;
  };
};
const outcomes = ['ok', 'timeout', 'lost', '429', '503', 'malformed', 'unavailable', 'full', 'stopped'] as const;
type Step = { outcome: typeof outcomes[number]; latency?: number };
export type ResourceScenario = Array<{ name: string } & (
  | { mode: 'simulate'; steps: Step[] }
  | { mode: 'replay'; fixture: Sample }
  | { mode: 'sandbox' }
)>;
type Event = { name: string; key: string; result: 'pending' | 'accepted'; at: number };
type Call = { name: string; at: number; outcome: Step['outcome']; applied: boolean };
export type ContractCheck = { name: string; revision: string; expected: Sample; actual: Sample; exercised: boolean };

function requireValid(value: unknown): asserts value {
  if (!value) throw new Error('Resource binding denied');
}
const valid = (s: string) => typeof s === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(s);
const time = (n: number) => Number.isSafeInteger(n) && n >= 0;

// Allowlist only contract fields. Never replay provider IDs, headers or raw payloads.
function sanitize({ revision, status, result }: Sample): Sample {
  requireValid(valid(revision) && Number.isInteger(status) && status >= 200 && status < 300 && status !== 204 && status !== 205 &&
    ['accepted', 'declined'].includes(result));
  return { revision, status, result };
}

export async function bindResources(run: ResourceRun, scenario: ResourceScenario) {
  requireValid(run.kind === 'test' && run.isolated === true && valid(run.runId) &&
    valid(run.branchId) && time(run.now) && Array.isArray(scenario) && scenario.length &&
    scenario.length <= 100 && new Set(run.definitions.map(d => d.name)).size === run.definitions.length);
  let now = run.now;
  let closed = false;
  const calls: Call[] = [];
  const events: Event[] = [];
  const applied = new Set<string>();
  const endpoints: Record<string, string> = Object.create(null);
  const routes = new Map<string, { check: ContractCheck; steps: Step[] }>();
  const namespace = run.runId + '/' + run.branchId;
  let sample: ContractCheck | undefined;
  for (const item of scenario) {
    const d = run.definitions.find(entry => entry.name === item.name);
    requireValid(d && valid(d.name) && !endpoints[d.name] && valid(d.revision) &&
      ['payment', 'storage', 'queue', 'database', 'job', 'service'].includes(d.kind) &&
      run.approvedEndpoints.includes(d.endpoint) && new URL(d.endpoint).protocol === 'https:' &&
      !new URL(d.endpoint).username && !new URL(d.endpoint).password);
    const check: ContractCheck = { name: d.name, revision: d.revision, expected: sanitize(d.contract),
      actual: { revision: d.revision, status: 200, result: 'accepted' }, exercised: false };
    let steps: Step[] = [];
    if (item.mode === 'simulate') {
      requireValid(Array.isArray(item.steps) && item.steps.length && item.steps.length <= 1000);
      steps = item.steps.map(({ outcome, latency = 0 }) => {
        requireValid(outcomes.includes(outcome) && time(latency) &&
          (outcome !== 'full' || d.kind === 'storage') &&
          (outcome !== 'stopped' || d.kind === 'queue' || d.kind === 'job'));
        return { outcome, latency };
      });
    } else if (item.mode === 'replay') {
      check.actual = sanitize(item.fixture);
    } else {
      const grant = run.sandbox;
      requireValid(item.mode === 'sandbox' && grant && grant.runId === run.runId &&
        grant.branchId === run.branchId && grant.name === d.name && grant.endpoint === d.endpoint &&
        ['on-demand', 'approved-schedule'].includes(grant.trigger));
      sample = check;
    }
    const url = 'https://resources.invalid/' + namespace + '/' + d.name;
    endpoints[d.name] = url;
    routes.set(url, { check, steps });
  }
  if (sample) sample.actual = sanitize(await run.sandbox!.sample());

  function after(ms: number) {
    requireValid(!closed && time(ms) && time(now + ms));
    return now + ms;
  }

  return {
    bindings: {
      endpoints: Object.freeze(endpoints),
      // Dispatch in process only. No DNS, redirects or network fallback.
      async request(endpoint: string, key: string) {
        const route = routes.get(endpoint);
        requireValid(!closed && route && valid(key));
        const { check, steps } = route;
        const { outcome, latency = 0 } = steps.shift() ?? { outcome: 'ok' };
        now = after(latency);
        const { name, actual } = check;
        check.exercised = true;
        const id = name + '/' + key;
        const apply = (outcome === 'ok' || outcome === 'lost') &&
          actual.result === 'accepted' && !applied.has(id);
        if (apply) applied.add(id);
        calls.push({ name, at: now, outcome, applied: apply });
        if (outcome === 'timeout' || outcome === 'lost')
          throw new DOMException('Resource timeout', 'TimeoutError');
        if (outcome === 'malformed') return new Response('{');
        if (outcome !== 'ok') {
          const status = { '429': 429, '503': 503, unavailable: 503, full: 507, stopped: 202 }[outcome];
          return Response.json({ result: outcome }, { status });
        }
        return Response.json({ key, result: actual.result }, { status: actual.status });
      },
    },
    schedule(name: string, key: string, result: Event['result'], delay: number) {
      requireValid(valid(key) && applied.has(name + '/' + key) && ['pending', 'accepted'].includes(result));
      events.push({ name, key, result, at: after(delay) });
      events.sort((a, b) => a.at - b.at);
    },
    advance(ms: number) {
      now = after(ms);
      const next = events.findIndex(e => e.at > now);
      return events.splice(0, next < 0 ? events.length : next);
    },
    ledger: () => structuredClone(calls),
    contracts: () => structuredClone(Array.from(routes.values(), r => r.check)),
    cleanup() {
      closed = true;
      events.length = 0;
      applied.clear();
      routes.clear();
    },
  };
}
