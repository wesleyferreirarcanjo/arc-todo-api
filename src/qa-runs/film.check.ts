import { strict as assert } from 'node:assert';
import { observedText, sampleText, validateDraft } from '../workflows/revisions';
import type { QaEnvironment } from './environment.entity';
import { allowsEffects, approveCapture, films, localEvidence } from './local-evidence';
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

// One `:id` of a reviewed test page stands for a new record. Everything else stays exact.
const recordSite = { id: 'e', kind: 'test', projectId: 'p', deployedBuild: 'b', origins: [origin], grants: [{ workflowId: 'w',
  accountId: 'member', origin, operations: ['submit'], reviewedPages: [{ path: '/clients/:id?tab=a', mask: [] },
  { path: '/crm?negocio=:id', mask: [] }, { path: '/bad/:id?b=:id', mask: [] }] }] } as unknown as QaEnvironment;
const recordRun = { projectId: 'p', state: { environment: recordSite, revision: { workflowId: 'w', projectId: 'p' } } } as unknown as QaRun;
const lands = (path: string) => {
  const branch = { persona: 'member', lease: { worker: 'local:x:7' },
    attempts: [{ action: 'click', stepId: 's', authorized: true }] } as unknown as Branch;
  const observation = { origin, tabId: '7', target: 's' };
  assert.ok(approveCapture(recordRun, branch, recordSite, { operation: 'submit', observation } as never, 'allow'));
  return !localEvidence(recordRun, branch, recordSite, { evidence: { origin, maskProfile: 'local-v1',
    beforePath: path, afterPath: path, before: 'x', after: 'x' } } as never).captureReason;
};
assert.equal(lands('/clients/42?tab=a'), true);
assert.equal(lands('/clients/8f14e45f-ceea-467a-9575-7f0e0f0e0f0e?tab=a'), true);
for (const path of ['/clients/new?tab=a', '/clients/42', '/clients/42?tab=b', '/clients/42/edit?tab=a', '/clients/x/../42?tab=a'])
  assert.equal(lands(path), false, path);
assert.equal(lands('/crm?negocio=42'), true);
assert.equal(lands('/crm?negocio=8f14e45f-ceea-467a-9575-7f0e0f0e0f0e'), true);
for (const path of ['/crm?negocio=new', '/crm?negocio=', '/crm', '/crm?x=42', '/crm?negocio=42&x=1', '/crm?x=1&negocio=42',
  '/crm/1?negocio=42', '/bad/1?b=2', '/bad/1?b=:id'])
  assert.equal(lands(path), false, path);

// Text a filming run may type: option labels of real screens, and test addresses only.
for (const value of ['Cível · 2ª Vara ★', 'Trabalhista / Rescisão', 'Proposta — revisão – final', 'Joa\u0303o', 'ana.lima@example.com',
  'ana@escritorio.test', '2026-12-31']) assert.equal(sampleText(value), true, value);
for (const value of ['ana@gmail.com', 'ana@example.com.br', 'ana@test', 'write to ana@example.com', 'a@b', 'Due: today',
  'abcdefgh/abcdefgh/abcdefgh/abcdefgh', 'x'.repeat(121)]) assert.equal(sampleText(value), false, value);
for (const value of ['Version 1.2.3', 'Sem permissao (403)']) assert.equal(observedText(value), true, value);
for (const value of ['12.345.678/0001-90', 'www.example.com/a', 'a · b', '★', 'a — b', 'a – b', 'ana@escritorio.test'])
  assert.equal(observedText(value), false, value);

// The same rule through the draft validator.
const failing = (observedValue: string) => ({
  module: 'm', journey: 'j', entry: 'a', environmentRef: 'e', setupRef: 's', personaRefs: [], provenance: 'p', mode: 'offline',
  budgets: { maxSteps: 2, timeoutMs: 1000 }, screens: [{ id: 'x', version: 1, description: 'd' }],
  steps: ['a', 'b'].map((id, i) => ({ id, action: i ? 'pass' : 'click', target: 't', screenId: 'x', preconditions: [], sideEffects: [],
    outcome: { expected: ['ok'], forbidden: ['no'], deadlineMs: 1000 }, checkpoint: 'none', requiresAi: false })),
  edges: [{ from: 'a', to: 'b', condition: 'ok' }],
  expectedFailure: { stepId: 'a', errorCode: 'text', observedValue },
}) as unknown as Parameters<typeof validateDraft>[0];
validateDraft(failing('Version 1.2.3'));
assert.throws(() => validateDraft(failing('12.345.678/0001-90')));
