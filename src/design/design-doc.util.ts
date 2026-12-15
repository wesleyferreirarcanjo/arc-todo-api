export const DESIGN_MAX_NODES = 5000;
export const DESIGN_MAX_DEPTH = 20;
export const DESIGN_MAX_DOC_BYTES = 5 * 1024 * 1024;

const NODE_TYPES = ['board', 'rect', 'ellipse', 'text', 'image', 'group', 'instance'];
const HEX_RE = /^#[0-9a-fA-F]{6}$/;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v);

/** True when the client saved on top of an older version than the stored one. */
export function isVersionConflict(
  baseVersion: number,
  currentVersion: number,
): boolean {
  return baseVersion !== currentVersion;
}

function checkNode(n: unknown, depth: number, state: { count: number }): string | null {
  if (!isObj(n)) return 'Every node must be an object.';
  const id = typeof n.id === 'string' && n.id ? n.id : null;
  if (!id) return 'A node is missing its id.';
  const at = `Node "${id}"`;
  state.count += 1;
  if (state.count > DESIGN_MAX_NODES) {
    return `A page can hold up to ${DESIGN_MAX_NODES} elements.`;
  }
  if (depth > DESIGN_MAX_DEPTH) {
    return `Elements can be nested up to ${DESIGN_MAX_DEPTH} levels (depth limit).`;
  }
  const type = n.type;
  if (typeof type !== 'string' || !NODE_TYPES.includes(type)) {
    return `${at} has an unknown type.`;
  }
  if (typeof n.name !== 'string') return `${at} has an invalid name.`;
  for (const k of ['x', 'y', 'w', 'h', 'rotation']) {
    if (!isNum(n[k])) return `${at} has an invalid ${k}.`;
  }
  if (!isNum(n.opacity) || n.opacity < 0 || n.opacity > 1) {
    return `${at} has an invalid opacity. Use a value from 0 to 1.`;
  }
  if (typeof n.visible !== 'boolean') return `${at} has an invalid visible flag.`;
  if (typeof n.locked !== 'boolean') return `${at} has an invalid locked flag.`;

  if (n.fill !== null && n.fill !== undefined) {
    const f = n.fill;
    if (
      !isObj(f) ||
      typeof f.color !== 'string' ||
      !HEX_RE.test(f.color) ||
      !isNum(f.opacity)
    ) {
      return `${at} has an invalid fill color. Use #RRGGBB.`;
    }
  }
  if (n.stroke !== null && n.stroke !== undefined) {
    const s = n.stroke;
    if (!isObj(s) || typeof s.color !== 'string' || !HEX_RE.test(s.color)) {
      return `${at} has an invalid stroke color. Use #RRGGBB.`;
    }
    if (!isNum(s.width) || s.width < 0) return `${at} has an invalid stroke width.`;
    if (s.style !== 'solid' && s.style !== 'dashed') {
      return `${at} has an invalid stroke style.`;
    }
  }
  if (n.mainComponentId !== undefined) {
    if (type === 'instance') return `${at} is a copy and cannot be a main component.`;
    if (typeof n.mainComponentId !== 'string' || !UUID_RE.test(n.mainComponentId)) {
      return `${at} has an invalid main component id.`;
    }
  }
  if (type === 'instance') {
    if (n.children !== undefined) return `${at} is an instance and cannot have children.`;
    if (typeof n.componentId !== 'string' || !UUID_RE.test(n.componentId)) {
      return `Instance "${id}" is missing a valid component.`;
    }
    if (!isObj(n.overrides)) return `Instance "${id}" has invalid overrides.`;
    return null;
  }
  const r = n.radius;
  const okRadius =
    (isNum(r) && r >= 0) ||
    (Array.isArray(r) && r.length === 4 && r.every((v) => isNum(v) && v >= 0));
  if (!okRadius) return `${at} has an invalid radius.`;

  const container = type === 'board' || type === 'group';
  if (n.children !== undefined && !container) {
    return `${at} cannot have children. Only boards and groups can.`;
  }
  if (n.clip !== undefined && (type !== 'board' || typeof n.clip !== 'boolean')) {
    return `${at} has an invalid clip setting.`;
  }

  if (type === 'text') {
    const t = n.text;
    if (!isObj(t)) return `Text node "${id}" is missing its text settings.`;
    if (typeof t.content !== 'string') return `${at} has invalid text content.`;
    if (typeof t.fontFamily !== 'string') return `${at} has an invalid font family.`;
    if (!isNum(t.fontSize) || t.fontSize <= 0) return `${at} has an invalid font size.`;
    if (!isNum(t.fontWeight) || t.fontWeight < 100 || t.fontWeight > 900) {
      return `${at} has an invalid font weight.`;
    }
    if (!isNum(t.lineHeight) || t.lineHeight <= 0) return `${at} has an invalid line height.`;
    if (!isNum(t.letterSpacing)) return `${at} has an invalid letter spacing.`;
    if (!['left', 'center', 'right'].includes(t.align as string)) {
      return `${at} has an invalid text alignment.`;
    }
    if (typeof t.color !== 'string' || !HEX_RE.test(t.color)) {
      return `${at} has an invalid text color. Use #RRGGBB.`;
    }
    if (!['width', 'height', 'fixed'].includes(t.autoSize as string)) {
      return `${at} has an invalid text size mode.`;
    }
  } else if (n.text !== undefined) {
    return `${at} cannot have text settings.`;
  }

  if (type === 'image') {
    const im = n.image;
    if (!isObj(im) || typeof im.assetId !== 'string' || !UUID_RE.test(im.assetId)) {
      return `Image node "${id}" is missing a valid image.`;
    }
    if (!['fill', 'contain', 'cover'].includes(im.fit as string)) {
      return `${at} has an invalid image fit.`;
    }
  } else if (n.image !== undefined) {
    return `${at} cannot have image settings.`;
  }

  if (n.children !== undefined) {
    if (!Array.isArray(n.children)) return `${at} has invalid children.`;
    for (const c of n.children) {
      const err = checkNode(c, depth + 1, state);
      if (err) return err;
    }
  }
  return null;
}

/** Returns a plain-sentence error, or null when the doc is valid. */
export function validateDesignDoc(doc: unknown): string | null {
  if (!isObj(doc)) return 'The page content must be an object.';
  if (doc.schema !== 1) return 'Unsupported schema version. Expected schema 1.';
  if (!Array.isArray(doc.nodes)) return 'The page content needs a nodes list.';
  const state = { count: 0 };
  for (const n of doc.nodes) {
    const err = checkNode(n, 1, state);
    if (err) return err;
  }
  return null;
}

export type MainSubtree = { id: string; name: string; nodeId: string; tree: Obj };

/** Every node carrying a `mainComponentId`, at any depth (a main may hold another main). */
export function extractMains(doc: unknown): MainSubtree[] {
  const out: MainSubtree[] = [];
  const walk = (n: unknown) => {
    if (!isObj(n)) return;
    if (typeof n.mainComponentId === 'string') {
      out.push({
        id: n.mainComponentId,
        name: typeof n.name === 'string' ? n.name : '',
        nodeId: String(n.id),
        tree: n,
      });
    }
    if (Array.isArray(n.children)) n.children.forEach(walk);
  };
  if (isObj(doc) && Array.isArray(doc.nodes)) doc.nodes.forEach(walk);
  return out;
}

/** Splits `Buttons / Primary` into path `Buttons` and name `Primary`. */
export function splitComponentName(full: string): { path: string; name: string } {
  const parts = full.split(' / ').map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return { path: '', name: full.trim() };
  const name = parts.pop() as string;
  return { path: parts.join(' / '), name };
}

function instanceTargets(tree: unknown, into: Set<string>): void {
  if (!isObj(tree)) return;
  if (tree.type === 'instance' && typeof tree.componentId === 'string') {
    into.add(tree.componentId);
  }
  if (Array.isArray(tree.children)) tree.children.forEach((c) => instanceTargets(c, into));
}

/** Name of a component that contains a copy of itself (directly or through others), else null. */
export function findCycle(
  components: { id: string; name: string; tree: unknown }[],
): string | null {
  const edges = new Map<string, Set<string>>();
  for (const c of components) {
    const targets = new Set<string>();
    instanceTargets(c.tree, targets);
    edges.set(c.id, targets);
  }
  const names = new Map(components.map((c) => [c.id, c.name]));
  const state = new Map<string, 1 | 2>();
  const visit = (id: string): string | null => {
    if (state.get(id) === 2) return null;
    if (state.get(id) === 1) return names.get(id) ?? id;
    state.set(id, 1);
    for (const t of edges.get(id) ?? []) {
      if (!edges.has(t)) continue;
      const hit = visit(t);
      if (hit) return hit;
    }
    state.set(id, 2);
    return null;
  };
  for (const id of edges.keys()) {
    const hit = visit(id);
    if (hit) return hit;
  }
  return null;
}

/** Reads width/height from PNG, JPEG, WebP and GIF header bytes. */
export function detectImage(
  buf: Buffer,
): { mime: string; width: number | null; height: number | null } | null {
  try {
    if (buf.length >= 24 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
      return { mime: 'image/png', width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    }
    if (buf.length >= 10 && buf.subarray(0, 3).toString('latin1') === 'GIF') {
      return { mime: 'image/gif', width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
    }
    if (buf.length >= 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') {
      const dims = webpSize(buf);
      return { mime: 'image/webp', ...dims };
    }
    if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
      return { mime: 'image/jpeg', ...jpegSize(buf) };
    }
  } catch {
    return null;
  }
  return null;
}

function webpSize(buf: Buffer): { width: number | null; height: number | null } {
  const chunk = buf.subarray(12, 16).toString('latin1');
  if (chunk === 'VP8X' && buf.length >= 30) {
    return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
  }
  if (chunk === 'VP8L' && buf.length >= 25) {
    const b = buf.readUInt32LE(21);
    return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 };
  }
  if (chunk === 'VP8 ' && buf.length >= 30) {
    return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
  }
  return { width: null, height: null };
}

function jpegSize(buf: Buffer): { width: number | null; height: number | null } {
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) {
      i += 1;
      continue;
    }
    const marker = buf[i + 1];
    if (marker === 0xff) {
      i += 1;
      continue;
    }
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    }
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      i += 2;
      continue;
    }
    i += 2 + buf.readUInt16BE(i + 2);
  }
  return { width: null, height: null };
}

if (require.main === module) {
  const assert = (cond: boolean, msg: string) => {
    if (!cond) throw new Error(`design self-check failed: ${msg}`);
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
    content: 'Hi',
    fontFamily: 'Figtree',
    fontSize: 16,
    fontWeight: 400,
    lineHeight: 1.4,
    letterSpacing: 0,
    align: 'left',
    color: '#112233',
    autoSize: 'width',
  };
  const msg = (doc: unknown) => validateDesignDoc(doc) ?? '';

  assert(validateDesignDoc({ schema: 1, nodes: [] }) === null, 'empty doc');
  const full = {
    schema: 1,
    nodes: [
      base('b', 'board', {
        clip: true,
        children: [
          base('r', 'rect', { fill: { color: '#FFFFFF', opacity: 1 } }),
          base('t', 'text', { text }),
        ],
      }),
    ],
  };
  assert(validateDesignDoc(full) === null, 'board with children');
  assert(msg({ schema: 2, nodes: [] }).includes('schema'), 'schema 2');
  assert(
    msg({ schema: 1, nodes: [base('r', 'rect', { children: [] })] }).includes('children'),
    'rect children',
  );
  assert(msg({ schema: 1, nodes: [base('t', 'text')] }).includes('text'), 'text missing');
  assert(
    msg({ schema: 1, nodes: [base('r', 'rect', { opacity: 1.5 })] }).includes('opacity'),
    'opacity',
  );
  assert(
    msg({ schema: 1, nodes: [base('r', 'rect', { fill: { color: 'red', opacity: 1 } })] }).includes('color'),
    'fill color',
  );
  const many = Array.from({ length: 5001 }, (_, i) => base(`n${i}`, 'rect'));
  assert(msg({ schema: 1, nodes: many }).includes('5000'), 'node count');
  let deep: Obj = base('d0', 'group', { children: [] });
  for (let i = 1; i < 21; i += 1) deep = base(`d${i}`, 'group', { children: [deep] });
  assert(msg({ schema: 1, nodes: [deep] }).includes('depth'), 'depth 21');
  assert(!isVersionConflict(3, 3), 'same version');
  assert(isVersionConflict(2, 3), 'older version');

  const CA = '11111111-1111-4111-8111-111111111111';
  const CB = '22222222-2222-4222-8222-222222222222';
  const inst = (id: string, componentId: string, extra: Obj = {}): Obj => {
    const n = base(id, 'instance', { componentId, overrides: {}, ...extra });
    delete n.radius;
    return n;
  };
  assert(validateDesignDoc({ schema: 1, nodes: [inst('i', CA)] }) === null, 'valid instance');
  assert(
    msg({ schema: 1, nodes: [inst('i', CA, { children: [] })] }).includes('instance'),
    'instance children',
  );
  assert(msg({ schema: 1, nodes: [inst('i', 'nope')] }).includes('component'), 'instance bad id');
  const mainDoc = {
    schema: 1,
    nodes: [
      base('m', 'board', { mainComponentId: CA, radius: 0, children: [base('r', 'rect')] }),
    ],
  };
  assert(validateDesignDoc(mainDoc) === null, 'main doc valid');
  assert(extractMains(mainDoc).length === 1 && extractMains(mainDoc)[0].id === CA, 'extractMains');
  assert(splitComponentName('Buttons / Primary').path === 'Buttons', 'split path');
  assert(splitComponentName('Button').name === 'Button', 'split plain');
  const a = { id: CA, name: 'A', tree: base('a', 'board', { children: [inst('ib', CB)] }) };
  const b = { id: CB, name: 'B', tree: base('b', 'board', { children: [inst('ia', CA)] }) };
  assert(findCycle([a, b]) !== null, 'A->B->A cycle');
  assert(findCycle([{ id: CA, name: 'A', tree: base('a', 'board', { children: [inst('s', CA)] }) }]) === 'A', 'self cycle');
  assert(findCycle([a, { id: CB, name: 'B', tree: base('b', 'board') }]) === null, 'no cycle');

  const png = Buffer.alloc(32);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png);
  png.writeUInt32BE(640, 16);
  png.writeUInt32BE(480, 20);
  const info = detectImage(png);
  assert(info?.mime === 'image/png' && info.width === 640 && info.height === 480, 'png header');
  assert(detectImage(Buffer.from('%PDF-1.4 not an image')) === null, 'pdf rejected');
  console.log('design self-check OK');
}
