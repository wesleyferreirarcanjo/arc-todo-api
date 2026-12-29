import { strict as assert } from 'node:assert';
import type { QaEnvironment } from './environment.entity';
import { allowsEffects, films } from './local-evidence';
import type { QaRun } from './qa-run.entity';
import type { Branch } from './run-state';

const origin = 'https://test.example.com';
const env = (kind: string, film?: boolean, operations = ['submit', 'create']) =>
  ({ kind, origins: [origin], grants: [{ workflowId: 'w', accountId: 'member', origin, operations, film }] }) as unknown as QaEnvironment;
const run = (environment: QaEnvironment) => ({ state: { environment, revision: { workflowId: 'w' } } }) as unknown as QaRun;
const member = { persona: 'member' } as Branch;

assert.equal(films(run(env('test', true)), member, env('test', true), origin), true);
// Production, a missing permission, a permission withdrawn during the run, another persona and another site never film.
assert.equal(films(run(env('production', true)), member, env('production', true), origin), false);
assert.equal(films(run(env('test')), member, env('test', true), origin), false);
assert.equal(films(run(env('test', true)), member, env('test'), origin), false);
assert.equal(films(run(env('test', true)), { persona: 'admin' } as Branch, env('test', true), origin), false);
assert.equal(films(run(env('test', true)), member, env('test', true), 'https://other.example.com'), false);
assert.equal(allowsEffects(run(env('test', true)), member, env('test', true), origin, ['create']), true);
assert.equal(allowsEffects(run(env('test', true)), member, env('test', true), origin, ['delete']), false);
assert.equal(allowsEffects(run(env('test')), member, env('test'), origin, ['create']), false);
