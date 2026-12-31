// What a need may hold, what a person may answer, and who counts as a person. No database access here.
import { isDeepStrictEqual } from 'node:util';
import { isAllowedCorsOrigin } from '../cors-origin.util';
import type { QaEnvironment } from '../qa-info/qa-info.util';
import type { NeedKind } from './goal-view.util';

export type DecideBody = {
  question: string;
  why: string;
  options: { id: string; label: string; good: string; bad: string }[];
  recommended: string;
  rule: string;
};

export type ApproveBody = {
  ask: string;
  url: string;
  loginLabel?: string;
  steps?: string[];
  checked: string[];
  build: string;
};

export type NeedAnswer = { optionId: string } | { ok: true } | { ok: false; note: string; evidenceId?: string };

type Parsed<T> = { value: T } | { error: string };

const isText = (value: unknown): value is string => typeof value === 'string' && !!value.trim() && value.length <= 2000;
const isTexts = (value: unknown): value is string[] => Array.isArray(value) && value.length <= 50 && value.every(isText);
const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

function unknownField(value: Record<string, unknown>, known: string[]): string | undefined {
  return Object.keys(value).find((key) => !known.includes(key));
}

function parseDecide(body: Record<string, unknown>): Parsed<DecideBody> {
  const extra = unknownField(body, ['question', 'why', 'options', 'recommended', 'rule']);
  if (extra) return { error: `A decide question has no field "${extra}".` };
  const { question, why, options, recommended, rule } = body;
  if (!isText(question) || !isText(why)) return { error: 'A decide question needs "question" and "why".' };
  if (!Array.isArray(options) || options.length < 2 || options.length > 4) {
    return { error: 'Give 2 to 4 options.' };
  }
  for (const option of options) {
    if (!isObject(option) || unknownField(option, ['id', 'label', 'good', 'bad']) ||
        !['id', 'label', 'good', 'bad'].every((key) => isText(option[key]))) {
      return { error: 'Each option needs "id", "label", "good" and "bad".' };
    }
  }
  const ids = (options as DecideBody['options']).map((option) => option.id);
  if (new Set(ids).size !== ids.length) return { error: 'Option ids must differ.' };
  if (!ids.includes(recommended as string)) return { error: '"recommended" must be the id of one option.' };
  if (!isText(rule) || !rule.includes('{answer}')) {
    return { error: '"rule" is the sentence saved for the system, with {answer} where the choice goes.' };
  }
  return { value: body as DecideBody };
}

function parseApprove(body: Record<string, unknown>): Parsed<ApproveBody> {
  const extra = unknownField(body, ['ask', 'url', 'loginLabel', 'steps', 'checked', 'build']);
  if (extra) return { error: `An approval has no field "${extra}".` };
  const { ask, url, loginLabel, steps, checked, build } = body;
  if (!isText(ask) || !isText(url) || !isText(build)) return { error: 'An approval needs "ask", "url" and "build".' };
  if (!isTexts(checked)) return { error: '"checked" is the list of what you checked.' };
  if (loginLabel !== undefined && !isText(loginLabel)) return { error: '"loginLabel" is a text.' };
  if (steps !== undefined && !isTexts(steps)) return { error: '"steps" is a list of texts.' };
  return { value: body as ApproveBody };
}

export function parseNeedBody(kind: NeedKind, body: unknown): Parsed<DecideBody | ApproveBody> {
  if (!isObject(body)) return { error: 'The body of the question is missing.' };
  return kind === 'decide' ? parseDecide(body) : parseApprove(body);
}

/** The url is a page of one of the project's test environments, never of a live one. */
export function isTestUrl(url: string, environments: QaEnvironment[]): boolean {
  const parse = (value: string) => {
    try {
      return new URL(value);
    } catch {
      return null;
    }
  };
  const target = parse(url);
  if (!target || !/^https?:$/.test(target.protocol) || target.username || target.password) return false;
  return environments.some((environment) => {
    const base = environment.kind === 'test' ? parse(environment.url) : null;
    if (!base || base.origin !== target.origin) return false;
    const path = base.pathname.replace(/\/$/, '');
    return target.pathname === path || target.pathname.startsWith(`${path}/`);
  });
}

export function parseAnswer(
  kind: NeedKind,
  body: Record<string, unknown>,
  answer: { optionId?: string; ok?: boolean; note?: string; evidenceId?: string },
): Parsed<NeedAnswer> {
  const given = Object.fromEntries(Object.entries(answer).filter(([, value]) => value !== undefined));
  if (kind === 'decide') {
    const known = (body as DecideBody).options.some((option) => option.id === given.optionId);
    return known && isDeepStrictEqual(Object.keys(given), ['optionId'])
      ? { value: { optionId: answer.optionId! } }
      : { error: 'Choose one of the options.' };
  }
  if (isDeepStrictEqual(given, { ok: true })) return { value: { ok: true } };
  if (given.ok !== false || given.optionId !== undefined) return { error: 'Answer "Looks right" or "Not yet".' };
  const note = answer.note?.trim();
  if (!note) return { error: '"Not yet" needs a note.' };
  return { value: { ok: false, note, ...(answer.evidenceId && { evidenceId: answer.evidenceId }) } };
}

type Headers = Record<string, string | string[] | undefined>;

export function isMcpRequest(headers: Headers): boolean {
  return headers['x-arc-source'] === 'mcp';
}

/**
 * Only a browser sends Origin on a write, and the MCP server says who it is.
 * ponytail: an agent that forges headers with the person's token passes; give agents their own token scope to close it.
 */
export function isPersonRequest(headers: Headers): boolean {
  const origin = headers.origin;
  return !isMcpRequest(headers) && typeof origin === 'string' && !!origin && isAllowedCorsOrigin(origin);
}

if (require.main === module) {
  const assert: typeof import('node:assert/strict') = require('node:assert/strict');
  const option = (id: string) => ({ id, label: id.toUpperCase(), good: 'g', bad: 'b' });
  const decide = { question: 'Q?', why: 'W', options: [option('a'), option('b')], recommended: 'a', rule: 'Use {answer}.' };
  const approve = { ask: 'Right?', url: 'https://test.local/pix', checked: ['Phone'], build: 'b1' };
  const ok = (kind: NeedKind, body: unknown) => 'value' in parseNeedBody(kind, body);

  assert.ok(ok('decide', decide));
  assert.ok(ok('decide', { ...decide, options: ['a', 'b', 'c', 'd'].map(option) }));
  for (const bad of [
    { ...decide, recommended: undefined },
    { ...decide, recommended: 'z' },
    { ...decide, options: [option('a')] },
    { ...decide, options: ['a', 'b', 'c', 'd', 'e'].map(option) },
    { ...decide, options: [option('a'), option('a')] },
    { ...decide, options: [option('a'), { id: 'b', label: 'B', good: 'g' }] },
    { ...decide, rule: 'No placeholder' },
    { ...decide, why: ' ' },
    { ...decide, extra: 1 },
    null,
  ]) assert.ok(!ok('decide', bad), JSON.stringify(bad));
  assert.ok(ok('approve', approve));
  assert.ok(ok('approve', { ...approve, loginLabel: 'Buyer', steps: ['Open'], checked: [] }));
  for (const bad of [{ ...approve, build: '' }, { ...approve, checked: 'all' }, { ...approve, steps: [1] }]) {
    assert.ok(!ok('approve', bad), JSON.stringify(bad));
  }

  const envs: QaEnvironment[] = [
    { name: 'Test', url: 'https://test.local/app/', kind: 'test' },
    { name: 'Live', url: 'https://shop.local', kind: 'live' },
  ];
  assert.ok(isTestUrl('https://test.local/app/pix?x=1', envs));
  assert.ok(isTestUrl('https://test.local/app', envs));
  for (const url of ['https://test.local/apple', 'https://shop.local/pix', 'https://test.local.evil.com/app',
    'http://test.local/app', 'https://u:p@test.local/app', 'javascript:alert(1)', 'nope']) {
    assert.ok(!isTestUrl(url, envs), url);
  }

  assert.ok('value' in parseAnswer('decide', decide, { optionId: 'b' }));
  assert.ok('error' in parseAnswer('decide', decide, { optionId: 'z' }));
  assert.ok('error' in parseAnswer('decide', decide, { ok: true }));
  assert.ok('value' in parseAnswer('approve', approve, { ok: true }));
  assert.ok('value' in parseAnswer('approve', approve, { ok: false, note: 'Blue' }));
  assert.ok('error' in parseAnswer('approve', approve, { ok: false, note: ' ' }));
  assert.ok('error' in parseAnswer('approve', approve, { optionId: 'a' }));

  const web = 'http://localhost:5173';
  assert.ok(isPersonRequest({ origin: web }));
  assert.ok(!isPersonRequest({}), 'the MCP server and scripts send no Origin');
  assert.ok(!isPersonRequest({ origin: web, 'x-arc-source': 'mcp' }));
  assert.ok(!isPersonRequest({ origin: 'https://evil.example' }));
  console.log('need rules: ok');
}
