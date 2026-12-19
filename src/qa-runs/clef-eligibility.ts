import { createHash } from 'node:crypto';
import type { DataSource } from 'typeorm';

type Account = { accountId: string; token: string };
const api = 'https://api.cloudflare.com/client/v4/';
const identity = (id: string) => createHash('sha256').update(id.toLowerCase()).digest('hex');

// Account identity pins for the approved slots 2, 3 and 6. Tokens can rotate.
export function approved(id: string) {
  return [
    '493dcb0458841d9b3fadec74884c0859517dd4d9cfe2e72775dbc97dad86ca79',
    '70fd073f2cc88f14680e2167c903d6fba9856ab8e5a11082e4c9fea311bf226d',
    '7c664fc61c5194822df3a7b1d0f906fe7f8becca0e4fbb097a8124b9e3672e4a',
  ].includes(identity(id));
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

export async function dispatch(pool: Account[], model: string, body: string, db?: DataSource) {
  if (!db) return;
  // Never switch accounts to extend a quota. An interrupted dispatch stays blocked
  // until reviewed. Commit the reservation independently of the runner transaction.
  const { accountId, token } = pool[0];
  const key = identity(accountId);
  const reserved = await db.query(
    `INSERT INTO qa_clef_eligibility (account, paused_until, reason)
     VALUES ($1, 'infinity', 'checking')
     ON CONFLICT (account) DO UPDATE SET paused_until='infinity', reason='checking', checked_at=now()
     WHERE qa_clef_eligibility.paused_until <= now() RETURNING account`,
    [key],
  );
  if (!reserved.length) return;
  const save = (until: string, reason: string) =>
    db.query('UPDATE qa_clef_eligibility SET paused_until=$2, reason=$3 WHERE account=$1',
      [key, until, reason]);
  const ready = new Date(0).toISOString();
  const account = 'accounts/' + accountId + '/';
  async function proofRequest(path: string) {
    try {
      return await request(path, token);
    } catch (error) {
      await save(ready, 'unavailable');
      throw error;
    }
  }
  const verify = await proofRequest('user/tokens/verify');
  const blocked = pause(verify);
  if (blocked) {
    await save(...blocked);
    return;
  }
  const auth = verify.ok && await verify.json();
  if (auth?.success !== true || auth.result?.status !== 'active' ||
      (auth.result.expires_on != null && !(Date.parse(auth.result.expires_on) > Date.now() + 10000))) {
    await save('infinity', 'unverified');
    return;
  }
  // Workers Free has a provider-enforced daily cutoff. Empty subscriptions,
  // a zone Free plan and zero usage are not evidence of Workers Free.
  const plans = await proofRequest(account + 'subscriptions');
  const limit = pause(plans);
  if (limit) {
    await save(...limit);
    return;
  }
  const proof = plans.ok && await plans.json();
  const subscription = proof?.result?.[0];
  if (proof?.success !== true || !Array.isArray(proof.result) || proof.result.length !== 1 ||
      proof.result_info?.total_count > 1 || subscription?.state !== 'Provisioned' ||
      subscription.price !== 0 || subscription.rate_plan?.id !== 'free' ||
      subscription.rate_plan.public_name !== 'Workers Free') {
    await save(ready, 'unverified');
    return;
  }
  const response = await request(account + 'ai/run/' + model, token, body);
  await save(...(pause(response) ?? [ready, response.ok ? 'verified' : 'unavailable'] as const));
  return response;
}
