import { validateDesignDoc } from './design-doc.util';

type Obj = Record<string, unknown>;
type DesignDoc = { schema: number; nodes: Obj[]; [k: string]: unknown };

export type DesignOp =
  | { op: 'add'; parent_id: string | null; index?: number; node: Obj }
  | { op: 'update'; id: string; patch: Obj }
  | { op: 'move'; id: string; parent_id: string | null; index: number }
  | { op: 'delete'; id: string };

export type DesignOpsResult =
  | { doc: DesignDoc; createdIds: string[] }
  | { error: string };

export const DESIGN_MAX_OPS = 500;

/** Fields a copy may override (BR-DESIGN-09). */
const OVERRIDE_FIELDS = new Set(['fill', 'stroke', 'opacity', 'visible', 'image', 'text']);
const UNSAFE_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

export interface DesignOpsOptions {
  /**
   * Review proposals (#arc-1025) may update copy content as `copyId/innerKey`; the patch becomes
   * an override on that copy. Off for `apply_design_ops`, which keeps editing real layers only.
   */
  copyOverrides?: boolean;
}

const isObj = (v: unknown): v is Obj =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const kids = (n: Obj): Obj[] | null =>
  Array.isArray(n.children) ? (n.children as Obj[]) : null;

/** Finds a node and the list that holds it. */
function locate(
  list: Obj[],
  id: string,
): { list: Obj[]; index: number; node: Obj } | null {
  for (let i = 0; i < list.length; i += 1) {
    if (list[i].id === id) return { list, index: i, node: list[i] };
    const inner = kids(list[i]);
    if (inner) {
      const hit = locate(inner, id);
      if (hit) return hit;
    }
  }
  return null;
}

function collectIds(n: Obj, into: Set<string>): void {
  if (typeof n.id === 'string') into.add(n.id);
  for (const c of kids(n) ?? []) collectIds(c, into);
}

function merge(target: Obj, patch: Obj): void {
  for (const [k, v] of Object.entries(patch)) {
    if (UNSAFE_KEYS.has(k)) continue;
    if (isObj(v) && isObj(target[k])) merge(target[k] as Obj, v);
    else target[k] = v;
  }
}

/** Fills the plain defaults an agent may leave out and gives every node an id. */
function prepare(
  n: unknown,
  taken: Set<string>,
  created: string[],
  newId: () => string,
): string | null {
  if (!isObj(n)) return 'Every added layer must be an object.';
  if (n.id === undefined || n.id === '') n.id = newId();
  if (typeof n.id !== 'string') return 'A layer id must be a string.';
  if (taken.has(n.id)) return `Layer id "${n.id}" is already used on this page.`;
  taken.add(n.id);
  created.push(n.id);
  const defaults: Obj = {
    name: typeof n.type === 'string' ? n.type : 'Layer',
    x: 0,
    y: 0,
    w: 100,
    h: 100,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    fill: null,
    stroke: null,
    radius: 0,
  };
  for (const [k, v] of Object.entries(defaults)) {
    if (n[k] === undefined) n[k] = v;
  }
  if (n.children !== undefined) {
    if (!Array.isArray(n.children)) return `Layer "${n.id}" has invalid children.`;
    for (const c of n.children) {
      const err = prepare(c, taken, created, newId);
      if (err) return err;
    }
  }
  return null;
}

/** `copyId/innerKey` update: merge into that copy's overrides[innerKey]. */
function overrideCopy(nodes: Obj[], id: string, patch: Obj): string | null {
  const slash = id.indexOf('/');
  const copy = slash > 0 ? locate(nodes, id.slice(0, slash)) : null;
  if (!copy || copy.node.type !== 'instance') return `no layer with id "${id}".`;
  const extra = Object.keys(patch).find((k) => !OVERRIDE_FIELDS.has(k));
  if (extra) return `a copy can't change "${extra}". Edit the main component instead.`;
  const key = id.slice(slash + 1);
  const overrides = isObj(copy.node.overrides) ? (copy.node.overrides as Obj) : {};
  const current = isObj(overrides[key]) ? structuredClone(overrides[key] as Obj) : {};
  merge(current, patch);
  copy.node.overrides = { ...overrides, [key]: current };
  return null;
}

function insertAt(list: Obj[], index: number | undefined, node: Obj): void {
  const at =
    index === undefined || index > list.length ? list.length : Math.max(0, index);
  list.splice(at, 0, node);
}

/**
 * Applies ops in order on a copy of the doc. All-or-nothing: the input is never
 * mutated, and the final doc must pass validateDesignDoc.
 */
export function applyDesignOps(
  input: DesignDoc,
  ops: DesignOp[],
  newId: () => string,
  options: DesignOpsOptions = {},
): DesignOpsResult {
  if (!Array.isArray(ops) || ops.length === 0) {
    return { error: 'Send at least one operation.' };
  }
  if (ops.length > DESIGN_MAX_OPS) {
    return { error: `Send up to ${DESIGN_MAX_OPS} operations at a time.` };
  }
  const doc = structuredClone(input);
  const taken = new Set<string>();
  for (const n of doc.nodes) collectIds(n, taken);
  const createdIds: string[] = [];

  for (let i = 0; i < ops.length; i += 1) {
    const op = ops[i] as Obj;
    const at = `Operation ${i + 1} (${String(op?.op)})`;
    if (!isObj(op)) return { error: `${at} must be an object.` };

    if (op.op === 'add') {
      const parentId = (op.parent_id ?? null) as string | null;
      let list = doc.nodes;
      if (parentId !== null) {
        const parent = locate(doc.nodes, parentId);
        if (!parent) return { error: `${at}: no layer with id "${parentId}".` };
        if (parent.node.type !== 'board' && parent.node.type !== 'group') {
          return { error: `${at}: layer "${parentId}" cannot hold children.` };
        }
        if (!kids(parent.node)) parent.node.children = [];
        list = kids(parent.node) as Obj[];
      }
      const err = prepare(op.node, taken, createdIds, newId);
      if (err) return { error: `${at}: ${err}` };
      insertAt(list, op.index as number | undefined, op.node as Obj);
    } else if (op.op === 'update') {
      const hit = locate(doc.nodes, String(op.id));
      if (!isObj(op.patch)) return { error: `${at}: patch must be an object.` };
      if (!hit && options.copyOverrides) {
        const err = overrideCopy(doc.nodes, String(op.id), op.patch);
        if (err) return { error: `${at}: ${err}` };
        continue;
      }
      if (!hit) return { error: `${at}: no layer with id "${String(op.id)}".` };
      for (const locked of ['id', 'type', 'children']) {
        if (locked in op.patch) {
          return {
            error: `${at}: "${locked}" cannot be changed with update. ${
              locked === 'children' ? 'Use add, move or delete.' : ''
            }`.trim(),
          };
        }
      }
      merge(hit.node, op.patch);
    } else if (op.op === 'move') {
      const hit = locate(doc.nodes, String(op.id));
      if (!hit) return { error: `${at}: no layer with id "${String(op.id)}".` };
      const parentId = (op.parent_id ?? null) as string | null;
      let list = doc.nodes;
      if (parentId !== null) {
        const inside = new Set<string>();
        collectIds(hit.node, inside);
        if (inside.has(parentId)) {
          return { error: `${at}: a layer cannot be moved into itself.` };
        }
        const parent = locate(doc.nodes, parentId);
        if (!parent) return { error: `${at}: no layer with id "${parentId}".` };
        if (parent.node.type !== 'board' && parent.node.type !== 'group') {
          return { error: `${at}: layer "${parentId}" cannot hold children.` };
        }
        if (!kids(parent.node)) parent.node.children = [];
        list = kids(parent.node) as Obj[];
      }
      hit.list.splice(hit.index, 1);
      insertAt(list, op.index as number, hit.node);
    } else if (op.op === 'delete') {
      const hit = locate(doc.nodes, String(op.id));
      if (!hit) return { error: `${at}: no layer with id "${String(op.id)}".` };
      hit.list.splice(hit.index, 1);
    } else {
      return { error: `${at}: unknown operation. Use add, update, move or delete.` };
    }
  }

  const invalid = validateDesignDoc(doc);
  if (invalid) return { error: invalid };
  return { doc, createdIds };
}

if (require.main === module) {
  const assert = (cond: boolean, msg: string) => {
    if (!cond) throw new Error(`design ops self-check failed: ${msg}`);
  };
  const base = (id: string, type: string, extra: Obj = {}): Obj => ({
    id,
    type,
    name: id,
    x: 0,
    y: 0,
    w: 10,
    h: 10,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    fill: null,
    stroke: null,
    radius: 0,
    ...extra,
  });
  const text = {
    content: 'Old',
    fontFamily: 'Figtree',
    fontSize: 16,
    fontWeight: 400,
    lineHeight: 1.4,
    letterSpacing: 0,
    align: 'left',
    color: '#112233',
    autoSize: 'width',
  };
  const start = (): DesignDoc => ({
    schema: 1,
    nodes: [base('b1', 'board', { children: [base('t1', 'text', { text })] })],
  });
  let n = 0;
  const newId = () => `new${(n += 1)}`;
  const ok = (r: DesignOpsResult) => {
    if ('error' in r) throw new Error(`design ops self-check failed: ${r.error}`);
    return r;
  };

  let r = ok(
    applyDesignOps(
      start(),
      [{ op: 'add', parent_id: 'b1', index: 0, node: { type: 'rect' } }],
      newId,
    ),
  );
  assert(
    (r.doc.nodes[0].children as Obj[])[0].id === r.createdIds[0] &&
      r.createdIds.length === 1,
    'add at index 0',
  );

  r = ok(
    applyDesignOps(
      start(),
      [{ op: 'update', id: 't1', patch: { text: { content: 'Hi' } } }],
      newId,
    ),
  );
  const t1 = (r.doc.nodes[0].children as Obj[])[0].text as Obj;
  assert(t1.content === 'Hi' && t1.fontSize === 16, 'deep merge keeps text fields');

  r = ok(
    applyDesignOps(
      start(),
      [{ op: 'move', id: 't1', parent_id: null, index: 0 }],
      newId,
    ),
  );
  assert(r.doc.nodes[0].id === 't1' && r.doc.nodes.length === 2, 'move to top');

  r = ok(applyDesignOps(start(), [{ op: 'delete', id: 'b1' }], newId));
  assert(r.doc.nodes.length === 0, 'delete removes board and children');

  const bad = applyDesignOps(
    start(),
    [{ op: 'update', id: 'zz', patch: {} }],
    newId,
  );
  assert('error' in bad && bad.error.includes('zz'), 'unknown id names it');

  const noText = applyDesignOps(
    start(),
    [{ op: 'add', parent_id: 'b1', node: { type: 'text' } }],
    newId,
  );
  assert('error' in noText && noText.error.includes('text'), 'validator error');

  const before = start();
  const clone = structuredClone(before);
  const mixed = applyDesignOps(
    before,
    [
      { op: 'add', parent_id: 'b1', node: { type: 'rect' } },
      { op: 'delete', id: 'nope' },
    ],
    newId,
  );
  assert('error' in mixed, 'second op fails');
  assert(JSON.stringify(before) === JSON.stringify(clone), 'input untouched');

  const loop = applyDesignOps(
    start(),
    [{ op: 'move', id: 'b1', parent_id: 'b1', index: 0 }],
    newId,
  );
  assert('error' in loop, 'move into itself rejected');
  const withCopy = (): DesignDoc => ({
    schema: 1,
    nodes: [base('i1', 'instance', { componentId: '11111111-1111-4111-8111-111111111111', overrides: {} })],
  });
  const relabel: DesignOp[] = [{ op: 'update', id: 'i1/label', patch: { text: { content: 'Sale' } } }];
  assert('error' in applyDesignOps(withCopy(), relabel, newId), 'copy paths stay off for apply_design_ops');
  r = ok(applyDesignOps(withCopy(), relabel, newId, { copyOverrides: true }));
  assert(
    JSON.stringify(r.doc.nodes[0].overrides) === '{"label":{"text":{"content":"Sale"}}}',
    'copy path becomes an override',
  );
  const geo = applyDesignOps(
    withCopy(),
    [{ op: 'update', id: 'i1/label', patch: { x: 3 } }],
    newId,
    { copyOverrides: true },
  );
  assert('error' in geo && geo.error.includes('"x"'), 'copy geometry refused');
  r = ok(
    applyDesignOps(
      start(),
      [{ op: 'update', id: 't1', patch: JSON.parse('{"__proto__":{"polluted":1}}') as Obj }],
      newId,
    ),
  );
  const t1after = (r.doc.nodes[0].children as Obj[])[0];
  assert(Object.getPrototypeOf(t1after) === Object.prototype, 'no prototype change');

  const fade = {
    id: 'm1', name: 'Fade', trigger: { kind: 'load' }, duration: 400,
    tracks: [{ id: 'k1', targetId: 't1', property: 'opacity', keyframes: [{ offset: 0, value: 0 }, { offset: 1, value: 1 }] }],
  };
  r = ok(applyDesignOps(start(), [{ op: 'update', id: 'b1', patch: { motion: [fade] } }], newId));
  assert(JSON.stringify(r.doc.nodes[0].motion) === JSON.stringify([fade]), 'motion saved through update');
  const animated = r.doc;
  const animatedCopy = JSON.stringify(animated);
  const badMotion = applyDesignOps(
    animated,
    [
      { op: 'update', id: 't1', patch: { text: { content: 'Changed' } } },
      { op: 'update', id: 'b1', patch: { motion: [{ ...fade, iterations: 1000 }] } },
    ],
    newId,
  );
  assert('error' in badMotion && badMotion.error.includes('repeat'), 'malformed motion rejected');
  assert(JSON.stringify(animated) === animatedCopy, 'rejected motion write changes nothing');
  const orphan = applyDesignOps(animated, [{ op: 'delete', id: 't1' }], newId);
  assert(!('error' in orphan), 'deleting an animated layer still saves; Preview reports the missing target');
  console.log('design ops self-check OK');
}
