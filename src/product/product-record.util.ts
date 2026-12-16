import { createHash } from 'crypto';
import { detectImage } from '../design/design-doc.util';

/**
 * Pure Product record rules: shape validation, canonical hashing and the
 * incremental merge plan. The service and the arc-todo-product skill helper
 * hash records the same way, so an unchanged record is never rewritten.
 */

export const PRODUCT_KINDS = [
  'concept',
  'module',
  'feature',
  'technical_concept',
  'implementation',
  'rule',
  'okf',
  'glossary',
  'image',
] as const;
export type ProductKind = (typeof PRODUCT_KINDS)[number];

export const PRODUCT_LINK_TYPES = [
  'depends_on',
  'uses',
  'explains',
  'implements',
  'rule',
  'okf',
  'glossary',
  'image',
  'related',
] as const;

export const EVIDENCE_STATUSES = [
  'verified',
  'illustrative',
  'stale',
  'unknown',
] as const;

export const PRODUCT_MAX_UPSERTS = 100;
export const PRODUCT_MAX_RECORDS = 5000;
const ID_RE = /^[a-z0-9][a-z0-9._-]{0,79}$/;
const MAX_BODY_BYTES = 64 * 1024;
const MAX_IMAGE_BODY_BYTES = 1_500_000;

export interface ProductLink {
  to: string;
  type: string;
  reason: string;
}

export interface ProductRecordInput {
  id: string;
  kind: ProductKind;
  parentId: string | null;
  title: string;
  summary: string;
  links: ProductLink[];
  body: Record<string, unknown>;
}

export interface ProductRecordPlanned extends ProductRecordInput {
  hash: string;
  searchText: string;
}

export interface ExistingRecordRef {
  id: string;
  parentId: string | null;
  hash: string;
}

type Result<T> = { ok: T } | { error: string };

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** JSON with object keys sorted at every depth; arrays keep their order. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (isObj(value)) {
    const keys = Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function hashProductRecord(r: ProductRecordInput): string {
  return createHash('sha256')
    .update(
      canonicalJson({
        id: r.id,
        kind: r.kind,
        parentId: r.parentId,
        title: r.title,
        summary: r.summary,
        links: r.links,
        body: r.body,
      }),
    )
    .digest('hex');
}

const str = (v: unknown, label: string, max: number, required = false): string | null => {
  if (v === undefined || v === null) {
    if (required) throw new Error(`${label} is required`);
    return null;
  }
  if (typeof v !== 'string') throw new Error(`${label} must be text`);
  if (required && !v.trim()) throw new Error(`${label} is required`);
  if (v.length > max) throw new Error(`${label} is longer than ${max} characters`);
  return v;
};

const strList = (v: unknown, label: string, maxItems: number, maxLen: number) => {
  if (v === undefined) return;
  if (!Array.isArray(v) || v.length > maxItems) {
    throw new Error(`${label} must be a list of at most ${maxItems} items`);
  }
  v.forEach((s, i) => str(s, `${label}[${i}]`, maxLen, true));
};

/** Relative repository path only: no drive, no root, no parent hops. */
export function isSafeRelativePath(p: string): boolean {
  if (!p || p.length > 300) return false;
  if (/^[\\/]/.test(p) || /^[a-zA-Z]:/.test(p) || p.includes('\0')) return false;
  return !p.split(/[\\/]/).some((seg) => seg === '..');
}

const BODY_TEXT_FIELDS = ['why', 'how', 'purpose', 'explanation', 'behavior'];
const BODY_KEYS = new Set([
  ...BODY_TEXT_FIELDS,
  'evidence',
  'source_revision',
  'limitations',
  'cases',
  'source',
  'text',
  'ref',
  'term',
  'definition',
  'image_id',
  'mime',
  'data_base64',
  'alt',
]);

function validateCases(v: unknown): void {
  if (v === undefined) return;
  if (!Array.isArray(v) || v.length > 20) {
    throw new Error('body.cases must be a list of at most 20 cases');
  }
  const ids = new Set<string>();
  v.forEach((c, i) => {
    const at = `body.cases[${i}]`;
    if (!isObj(c)) throw new Error(`${at} must be an object`);
    const allowed = new Set(['id', 'label', 'normal', 'conditions', 'decision', 'outcome', 'limit', 'rule_id']);
    const extra = Object.keys(c).find((k) => !allowed.has(k));
    if (extra) throw new Error(`${at}.${extra} is not a case field`);
    const id = str(c.id, `${at}.id`, 80, true)!;
    if (ids.has(id)) throw new Error(`${at}.id repeats ${id}`);
    ids.add(id);
    str(c.label, `${at}.label`, 200, true);
    str(c.decision, `${at}.decision`, 2000, true);
    str(c.outcome, `${at}.outcome`, 500, true);
    str(c.limit, `${at}.limit`, 1000);
    str(c.rule_id, `${at}.rule_id`, 80);
    if (c.normal !== undefined && typeof c.normal !== 'boolean') {
      throw new Error(`${at}.normal must be true or false`);
    }
    if (!isObj(c.conditions) || Object.keys(c.conditions).length > 20) {
      throw new Error(`${at}.conditions must map at most 20 names to values`);
    }
    for (const [k, val] of Object.entries(c.conditions)) {
      str(k, `${at}.conditions key`, 80, true);
      str(val, `${at}.conditions.${k}`, 200, true);
    }
  });
}

function validateSource(v: unknown): void {
  if (v === undefined) return;
  if (!isObj(v)) throw new Error('body.source must be an object');
  const allowed = new Set(['path', 'start_line', 'lines', 'highlight', 'explanation', 'symbol']);
  const extra = Object.keys(v).find((k) => !allowed.has(k));
  if (extra) throw new Error(`body.source.${extra} is not a source field`);
  const path = str(v.path, 'body.source.path', 300, true)!;
  if (!isSafeRelativePath(path)) {
    throw new Error('body.source.path must be a relative repository path');
  }
  str(v.symbol, 'body.source.symbol', 200);
  str(v.explanation, 'body.source.explanation', 4000);
  if (!Number.isInteger(v.start_line) || (v.start_line as number) < 1) {
    throw new Error('body.source.start_line must be a line number');
  }
  // Code excerpts keep their blank lines, so each line is any text, empty included.
  if (!Array.isArray(v.lines) || v.lines.length === 0 || v.lines.length > 200) {
    throw new Error('body.source.lines must hold the excerpt (at most 200 lines)');
  }
  v.lines.forEach((s, i) => str(s ?? 0, `body.source.lines[${i}]`, 400));
  const start = v.start_line as number;
  const end = start + v.lines.length - 1;
  if (v.highlight !== undefined) {
    if (!Array.isArray(v.highlight) || v.highlight.length > 200) {
      throw new Error('body.source.highlight must be a list of line numbers');
    }
    for (const n of v.highlight) {
      if (!Number.isInteger(n) || n < start || n > end) {
        throw new Error(`body.source.highlight line ${String(n)} is outside the excerpt`);
      }
    }
  }
}

function validateBody(kind: ProductKind, body: Record<string, unknown>): void {
  const extra = Object.keys(body).find((k) => !BODY_KEYS.has(k));
  if (extra) throw new Error(`body.${extra} is not a Product field`);
  for (const f of BODY_TEXT_FIELDS) str(body[f], `body.${f}`, 8000);
  if (body.evidence !== undefined && !(EVIDENCE_STATUSES as readonly unknown[]).includes(body.evidence)) {
    throw new Error(`body.evidence must be one of ${EVIDENCE_STATUSES.join(', ')}`);
  }
  str(body.source_revision, 'body.source_revision', 80);
  strList(body.limitations, 'body.limitations', 30, 1000);
  validateCases(body.cases);
  validateSource(body.source);
  str(body.text, 'body.text', 20000);
  str(body.ref, 'body.ref', 200);
  str(body.term, 'body.term', 120, kind === 'glossary');
  str(body.definition, 'body.definition', 2000, kind === 'glossary');
  str(body.image_id, 'body.image_id', 80);
  const isImage = kind === 'image';
  for (const k of ['mime', 'data_base64'] as const) {
    if (!isImage && body[k] !== undefined) throw new Error(`body.${k} belongs to image records`);
  }
  if (isImage) {
    str(body.alt, 'body.alt', 500, true);
    const data = str(body.data_base64, 'body.data_base64', MAX_IMAGE_BODY_BYTES, true)!;
    const info = detectImage(Buffer.from(data, 'base64'));
    if (!info) throw new Error('body.data_base64 must be a PNG, JPEG, GIF or WebP image');
    if (body.mime !== info.mime) throw new Error(`body.mime must be ${info.mime}`);
  } else {
    str(body.alt, 'body.alt', 500);
  }
  const bytes = Buffer.byteLength(JSON.stringify(body));
  if (bytes > (isImage ? MAX_IMAGE_BODY_BYTES + 4096 : MAX_BODY_BYTES)) {
    throw new Error('body is too large');
  }
}

/** Shape only: bounded typed fields, no cross-record checks. */
export function normalizeUpsert(raw: unknown, index: number): Result<ProductRecordInput> {
  const at = `upserts[${index}]`;
  try {
    if (!isObj(raw)) throw new Error('must be an object');
    const allowed = new Set(['id', 'kind', 'parentId', 'title', 'summary', 'links', 'body']);
    const extra = Object.keys(raw).find((k) => !allowed.has(k));
    if (extra) throw new Error(`${extra} is not a record field`);
    const id = str(raw.id, 'id', 80, true)!;
    if (!ID_RE.test(id)) throw new Error('id must be lowercase letters, digits, dot, dash or underscore');
    if (!(PRODUCT_KINDS as readonly unknown[]).includes(raw.kind)) {
      throw new Error(`kind must be one of ${PRODUCT_KINDS.join(', ')}`);
    }
    const kind = raw.kind as ProductKind;
    const parentId = str(raw.parentId, 'parentId', 80);
    const title = str(raw.title, 'title', 200, true)!.trim();
    const summary = (str(raw.summary, 'summary', 1000) ?? '').trim();
    const linksRaw = raw.links ?? [];
    if (!Array.isArray(linksRaw) || linksRaw.length > 50) {
      throw new Error('links must be a list of at most 50 links');
    }
    const links = linksRaw.map((l, i) => {
      if (!isObj(l)) throw new Error(`links[${i}] must be an object`);
      const to = str(l.to, `links[${i}].to`, 80, true)!;
      if (!(PRODUCT_LINK_TYPES as readonly unknown[]).includes(l.type)) {
        throw new Error(`links[${i}].type must be one of ${PRODUCT_LINK_TYPES.join(', ')}`);
      }
      const reason = str(l.reason, `links[${i}].reason`, 300, true)!.trim();
      return { to, type: l.type as string, reason };
    });
    const body = raw.body ?? {};
    if (!isObj(body)) throw new Error('body must be an object');
    validateBody(kind, body);
    return { ok: { id, kind, parentId, title, summary, links, body } };
  } catch (e) {
    return { error: `${at}: ${(e as Error).message}` };
  }
}

/** Lowercased text the index search runs on, never returned to callers. */
export function buildSearchText(r: ProductRecordInput): string {
  const b = r.body;
  const parts: unknown[] = [r.title, r.summary, b.term, b.definition, b.text, b.ref];
  if (Array.isArray(b.limitations)) parts.push(...b.limitations);
  if (Array.isArray(b.cases)) {
    for (const c of b.cases as Array<Record<string, unknown>>) {
      parts.push(c.label, c.outcome, c.rule_id, ...Object.keys((c.conditions as object) ?? {}));
    }
  }
  return parts
    .filter((p): p is string => typeof p === 'string' && p.length > 0)
    .join('\n')
    .toLowerCase()
    .slice(0, 20000);
}

/**
 * Validate the whole batch against the stored project, then keep only
 * records whose canonical hash changed. Any error rejects the batch.
 * ponytail: loads every record ref of the project per write (O(n), capped at
 * PRODUCT_MAX_RECORDS); move parent/link checks into SQL if projects grow past that.
 */
export function planProductPatch(
  existing: ExistingRecordRef[],
  upsertsRaw: unknown,
): Result<{ changed: ProductRecordPlanned[]; unchangedIds: string[] }> {
  if (!Array.isArray(upsertsRaw)) return { error: 'upserts must be a list' };
  if (upsertsRaw.length > PRODUCT_MAX_UPSERTS) {
    return { error: `Send at most ${PRODUCT_MAX_UPSERTS} records per change` };
  }
  const upserts: ProductRecordInput[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < upsertsRaw.length; i++) {
    const n = normalizeUpsert(upsertsRaw[i], i);
    if ('error' in n) return n;
    if (seen.has(n.ok.id)) return { error: `upserts[${i}]: id ${n.ok.id} appears twice` };
    seen.add(n.ok.id);
    upserts.push(n.ok);
  }

  const parents = new Map(existing.map((r) => [r.id, r.parentId]));
  for (const u of upserts) parents.set(u.id, u.parentId);
  if (parents.size > PRODUCT_MAX_RECORDS) {
    return { error: `A project Product holds at most ${PRODUCT_MAX_RECORDS} records` };
  }

  for (const u of upserts) {
    if (u.parentId !== null) {
      if (u.parentId === u.id) return { error: `${u.id}: a record cannot be its own parent` };
      if (!parents.has(u.parentId)) return { error: `${u.id}: parent ${u.parentId} is not in this project` };
    }
    for (const l of u.links) {
      if (!parents.has(l.to)) return { error: `${u.id}: link target ${l.to} is not in this project` };
    }
    const imageId = u.body.image_id;
    if (typeof imageId === 'string' && !parents.has(imageId)) {
      return { error: `${u.id}: image ${imageId} is not in this project` };
    }
  }
  // Parent chains must end at a root; links may point both ways.
  for (const u of upserts) {
    const visited = new Set<string>([u.id]);
    let cur = u.parentId;
    while (cur !== null) {
      if (visited.has(cur)) return { error: `${u.id}: parent chain forms a cycle` };
      visited.add(cur);
      cur = parents.get(cur) ?? null;
    }
  }

  const stored = new Map(existing.map((r) => [r.id, r.hash]));
  const changed: ProductRecordPlanned[] = [];
  const unchangedIds: string[] = [];
  for (const u of upserts) {
    const hash = hashProductRecord(u);
    if (stored.get(u.id) === hash) unchangedIds.push(u.id);
    else changed.push({ ...u, hash, searchText: buildSearchText(u) });
  }
  return { ok: { changed, unchangedIds } };
}

if (require.main === module) {
  const assert = (cond: unknown, msg: string) => {
    if (!cond) throw new Error(`product self-check failed: ${msg}`);
  };
  const okOf = <T>(r: Result<T>): T => {
    if ('error' in r) throw new Error(`product self-check failed: ${r.error}`);
    return r.ok;
  };
  const rec = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    kind: 'feature',
    parentId: 'names',
    title: id,
    ...extra,
  });
  const refs = (rs: ProductRecordPlanned[], base: ExistingRecordRef[] = []) => {
    const map = new Map(base.map((r) => [r.id, r]));
    for (const r of rs) map.set(r.id, { id: r.id, parentId: r.parentId, hash: r.hash });
    return [...map.values()];
  };

  const first = okOf(
    planProductPatch([], [
      { id: 'names', kind: 'module', parentId: null, title: 'Names' },
      rec('feature-a', { summary: 'A' }),
      rec('feature-b', { summary: 'B', links: [{ to: 'feature-a', type: 'depends_on', reason: 'reads A' }] }),
    ]),
  );
  assert(first.changed.length === 3, 'first write stores all records');
  let stored = refs(first.changed);
  const hashB = stored.find((r) => r.id === 'feature-b')!.hash;

  const editA = okOf(planProductPatch(stored, [rec('feature-a', { summary: 'A2' })]));
  assert(editA.changed.length === 1 && editA.changed[0].id === 'feature-a', 'only A changes');
  stored = refs(editA.changed, stored);
  assert(stored.find((r) => r.id === 'feature-b')!.hash === hashB, 'B keeps its hash');

  const replay = okOf(planProductPatch(stored, [rec('feature-a', { summary: 'A2' })]));
  assert(replay.changed.length === 0 && replay.unchangedIds[0] === 'feature-a', 'repeat is a no-op');

  const reordered = okOf(planProductPatch(stored, [{ title: 'feature-a', parentId: 'names', summary: 'A2', kind: 'feature', id: 'feature-a' }]));
  assert(reordered.changed.length === 0, 'key order does not change the hash');

  assert('error' in planProductPatch(stored, [rec('c', { parentId: 'missing' })]), 'unknown parent fails');
  assert('error' in planProductPatch(stored, [{ id: 'names', kind: 'module', parentId: 'feature-a', title: 'Names' }]), 'cycle fails');
  const reciprocal = planProductPatch(stored, [
    rec('feature-a', { links: [{ to: 'feature-b', type: 'depends_on', reason: 'B feeds A' }] }),
  ]);
  assert('ok' in reciprocal, 'reciprocal dependency links are allowed');

  const mixed = planProductPatch(stored, [
    rec('feature-c', { summary: 'fine' }),
    rec('feature-d', { links: [{ to: 'other-project-record', type: 'uses', reason: 'x' }] }),
  ]);
  assert('error' in mixed, 'one bad reference rejects the whole batch');

  assert('error' in planProductPatch([], [{ id: 'Bad Id', kind: 'concept', title: 'x' }]), 'id shape enforced');
  assert('error' in planProductPatch([], [{ id: 'x', kind: 'script', title: 'x' }]), 'kind enforced');
  assert('error' in planProductPatch([], [{ id: 'x', kind: 'concept', title: 'x', body: { html: '<b>' } }]), 'unknown body field rejected');
  assert(
    'error' in planProductPatch([], [{ id: 'img', kind: 'image', title: 'x', body: { alt: 'a', mime: 'image/png', data_base64: Buffer.from('%PDF-1.4').toString('base64') } }]),
    'non-raster image rejected',
  );
  const png = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png);
  png.writeUInt32BE(10, 16);
  png.writeUInt32BE(10, 20);
  assert(
    'ok' in planProductPatch([], [{ id: 'img', kind: 'image', title: 'x', body: { alt: 'a', mime: 'image/png', data_base64: png.toString('base64') } }]),
    'png image accepted',
  );
  const src = (path: string) => ({
    id: 'impl', kind: 'implementation', title: 'x',
    body: { source: { path, start_line: 10, lines: ['a', 'b'], highlight: [11] } },
  });
  assert('ok' in planProductPatch([], [src('arc-todo-api/src/name-sessions/name-check.util.ts')]), 'relative source accepted');
  assert('error' in planProductPatch([], [src('../secrets/.env')]), 'parent hop rejected');
  assert('error' in planProductPatch([], [src('C:/Users/x.ts')]), 'absolute path rejected');
  assert(
    'error' in planProductPatch([], [{ ...src('a.ts'), body: { source: { path: 'a.ts', start_line: 10, lines: ['a'], highlight: [40] } } }]),
    'highlight outside excerpt rejected',
  );
  const lines = (l: unknown[]) => ({ ...src('a.ts'), body: { source: { path: 'a.ts', start_line: 10, lines: l } } });
  assert('ok' in planProductPatch([], [lines(['a', '', '  ', 'b'])]), 'blank excerpt lines accepted');
  assert('error' in planProductPatch([], [lines(['a', null])]), 'non-text excerpt line rejected');
  const search = buildSearchText(okOf(normalizeUpsert(rec('f', { body: { limitations: ['RDAP timeout'], cases: [{ id: 'n', label: 'Normal', conditions: { rdap: 'available' }, decision: 'd', outcome: 'available' }] } }), 0)));
  assert(search.includes('rdap timeout') && search.includes('rdap'), 'limitations and conditions are searchable');
  assert(canonicalJson({ b: 1, a: [2, { d: 1, c: 2 }] }) === '{"a":[2,{"c":2,"d":1}],"b":1}', 'canonical json');
  console.log('product self-check OK');
}
