import { createHash } from 'node:crypto';
import type { DataSource } from 'typeorm';

type Account = { accountId: string; token: string };
const api = 'https://api.cloudflare.com/client/v4/';
const identity = (id: string) => createHash('sha256').update(id.toLowerCase()).digest('hex');
const slot2 = '493dcb0458841d9b3fadec74884c0859517dd4d9cfe2e72775dbc97dad86ca79';
const slot3 = '70fd073f2cc88f14680e2167c903d6fba9856ab8e5a11082e4c9fea311bf226d';
const slot4 = 'ac88807f510015f19be47be010bbf5b057258a5d22d7499dc719fc4a0321da3f';
const slot5 = 'e36e3e80dd72e00d4dc57502eab10f00e077e5e704ec2c4d3d089bc0a5646bdf';
const slot6 = '7c664fc61c5194822df3a7b1d0f906fe7f8becca0e4fbb097a8124b9e3672e4a';

// Account identity pins survive token rotation.
export function approved(id: string) {
  return reviewed.has(identity(id));
}

type Subscription = {
  id?: string;
  product?: { name: string };
  rate_plan?: { id: string; public_name: string; scope: string; is_contract: boolean; externally_managed: boolean };
  state: string;
  price: number;
};

const zone = 'prod_cloudflare:free:zone:Cloudflare Free Plan';
const storage = 'prod_r2:r2_paid:account:R2 Paid';
const reviewed = new Map([
  [slot2, [zone, storage, 'beta_analytics_engine_api:beta_analytics_engine_api:account:Beta Analytics Engine API']],
  [slot4, [zone, zone, zone]],
  [slot5, ['prod_teams:teams_free:account:Teams Free Base']],
  [slot6, [zone, storage]],
]);

export function workersFree(key: string, proof: {
  success: boolean;
  result: Subscription[];
  result_info?: { page: number; total_pages: number; count: number; total_count: number; next_page: boolean };
}) {
  if (key === slot3) return false;
  const info = proof?.result_info;
  if (proof?.success !== true || !Array.isArray(proof.result) || info?.page !== 1 ||
      info.total_pages !== 1 || info.next_page !== false || info.count !== proof.result.length ||
      info.total_count !== proof.result.length) return false;
  const [only] = proof.result;
  if (proof.result.length === 1 && only?.state === 'Provisioned' && only.price === 0 &&
      only.rate_plan?.id === 'free' && only.rate_plan.public_name === 'Workers Free') return true;

  // Workers Free is the default and can be absent from /subscriptions. Only accept
  // a complete inventory reviewed against that account's Workers dashboard.
  const inventory = reviewed.get(key);
  if (!inventory || proof.result.length !== inventory.length) return false;
  if (key === slot4 && (proof.result.some(row => !/^[a-f0-9]{32}$/i.test(row?.id ?? '')) ||
      new Set(proof.result.map(row => row.id?.toLowerCase())).size !== inventory.length)) return false;
  const expected = [...inventory];
  return proof.result.every((row) => {
    const plan = row?.rate_plan;
    if (row?.state !== 'Paid' || row.price !== 0 || plan?.is_contract !== false ||
        plan.externally_managed !== false) return false;
    const index = expected.indexOf([row.product?.name, plan.id, plan.scope, plan.public_name].join(':'));
    if (index < 0) return false;
    expected.splice(index, 1);
    return true;
  });
}

function request(path: string, token: string, body?: string) {
  return fetch(api + path, {
    method: body ? 'POST' : 'GET',
    redirect: 'error',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body,
    signal: AbortSignal.timeout(5000),
  });
}

function pause(response: Response): [string, string] | undefined {
  if ([401, 403].includes(response.status)) return ['infinity', 'quarantined'];
  if (![402, 429].includes(response.status)) return;
  const now = Date.now();
  const midnight = (Math.floor(now / 86400000) + 1) * 86400000;
  const retry = response.headers.get('Retry-After')?.trim() ?? '';
  const until = /^\d+$/.test(retry) ? now + Number(retry) * 1000 : Date.parse(retry);
  return [new Date(Math.max(midnight, until || 0)).toISOString(), 'exhausted'];
}

// Cloudflare Workers AI pricing, neurons per million input tokens. Images
// count toward the context limit and both Clef models have no output charge.
const rates = new Map([
  ['@cf/cloudflare/clef-flash', { rate: 3455, context: 24576 }],
  ['@cf/cloudflare/clef', { rate: 21818, context: 65536 }],
]);

async function verify(accountId: string, token: string): Promise<[string, string] | undefined> {
  const ready = new Date(0).toISOString();
  try {
    const response = await request('user/tokens/verify', token);
    if (!response.ok) return pause(response) ?? [ready, 'unavailable'];
    const auth = await response.json();
    if (auth?.success !== true || auth.result?.status !== 'active' ||
        (auth.result.expires_on != null && !(Date.parse(auth.result.expires_on) > Date.now() + 10000)))
      return ['infinity', 'unverified'];
    const plans = await request('accounts/' + accountId + '/subscriptions', token);
    if (!plans.ok) return pause(plans) ?? [ready, 'unavailable'];
    if (!workersFree(identity(accountId), await plans.json())) return [ready, 'unverified'];
  } catch {
    // No inference was attempted. Record the failed check before trying another slot.
    return [ready, 'unavailable'];
  }
}

export async function dispatch(pool: Account[], model: string, body: string, db?: DataSource) {
  const price = rates.get(model);
  if (!db || !price) return;
  const cost = (tokens: number) => Math.ceil(tokens * price.rate / 1_000_000);
  const reserve = cost(price.context);
  // One inference at a time across replicas. A crash leaves the day closed.
  // Commit separately from the caller's transaction so rollback never restores quota.
  const [lock] = await db.query(
    `INSERT INTO qa_clef_daily AS d (day, neurons, busy)
     SELECT (now() AT TIME ZONE 'UTC')::date, $1, true
     WHERE NOT EXISTS (SELECT 1 FROM qa_clef_eligibility
       WHERE reason='exhausted' AND paused_until > now())
     ON CONFLICT (day) DO UPDATE SET neurons=d.neurons+$1, busy=true
     WHERE NOT d.busy AND d.neurons+$1 <= 10000
     RETURNING day::text AS day`,
    [reserve],
  );
  if (!lock) return;
  let charge = 0;
  try {
    for (const { accountId, token } of pool) {
      const key = identity(accountId);
      const reserved = await db.query(
        `INSERT INTO qa_clef_eligibility (account, paused_until, reason)
         VALUES ($1, 'infinity', 'checking')
         ON CONFLICT (account) DO UPDATE SET paused_until='infinity', reason='checking', checked_at=now()
         WHERE qa_clef_eligibility.paused_until <= now() RETURNING account`,
        [key],
      );
      if (!reserved.length) continue;
      const save = (until: string, reason: string) =>
        db.query('UPDATE qa_clef_eligibility SET paused_until=$2, reason=$3 WHERE account=$1',
          [key, until, reason]);
      const blocked = await verify(accountId, token);
      if (blocked) {
        await save(...blocked);
        if (blocked[1] === 'exhausted') {
          charge = 10000;
          return;
        }
        continue;
      }
      const ready = new Date(0).toISOString();
      // Do not send a request against yesterday's reservation across midnight.
      if (new Date(Date.now() + 10000).toISOString().slice(0, 10) !== lock.day) {
        await save(ready, 'unavailable');
        return;
      }
      // Never retry a submitted image, even on timeout or malformed usage.
      charge = reserve;
      const response = await request('accounts/' + accountId + '/ai/run/' + model, token, body);
      const stop = pause(response);
      if (stop?.[1] === 'exhausted') charge = 10000;
      if (stop) await save(...stop);
      else if (response.status >= 500) await save(new Date(Date.now() + 60000).toISOString(), 'unavailable');
      else await save(ready, response.ok ? 'verified' : 'unavailable');
      if (response.ok) {
        const data = await response.clone().json();
        const tokens = data?.result?.usage?.input_tokens;
        if (data?.success === true && [model, model.split('/').pop()].includes(data.result?.model) &&
            Number.isSafeInteger(tokens) && tokens > 0 && tokens <= price.context)
          charge = cost(tokens);
      }
      return response;
    }
  } finally {
    await db.query('UPDATE qa_clef_daily SET busy=false, neurons=neurons-$2 WHERE day=$1',
      [lock.day, reserve - charge]);
  }
}
