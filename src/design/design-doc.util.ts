import { checkEffects, checkRichText, imagePositionOk } from './design-paint.util';

export const DESIGN_MAX_NODES = 5000;
export const DESIGN_MAX_DEPTH = 20;
export const DESIGN_MAX_DOC_BYTES = 5 * 1024 * 1024;

const NODE_TYPES = ['board', 'rect', 'ellipse', 'text', 'image', 'group', 'path', 'bool', 'instance'];
const BOOL_OPS = ['union', 'difference', 'intersection', 'exclude'];
const BOOL_CHILD_TYPES = ['rect', 'ellipse', 'path', 'bool'];
const PATH_D_RE = /^[MLCZmlcz0-9eE.,\s-]+$/;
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

const FLEX_DIRS = ['row', 'row-reverse', 'column', 'column-reverse'];
const FLEX_ALIGN = ['start', 'center', 'end', 'stretch'];
const FLEX_JUSTIFY = ['start', 'center', 'end', 'space-between', 'space-around', 'space-evenly'];
const FLEX_CONTENT = ['start', 'center', 'end', 'space-between', 'stretch'];
const TRACK_KINDS = ['fixed', 'fr', 'auto', 'percent'];
const SIZING = ['fixed', 'fill', 'hug'];
const ALIGN_SELF = ['auto', 'start', 'center', 'end', 'stretch'];
const CONSTRAINT_H = ['left', 'right', 'left-right', 'center', 'scale'];
const CONSTRAINT_V = ['top', 'bottom', 'top-bottom', 'center', 'scale'];

const isGap = (g: unknown) =>
  isObj(g) && isNum(g.row) && g.row >= 0 && isNum(g.column) && g.column >= 0;
const isPadding = (p: unknown) =>
  Array.isArray(p) && p.length === 4 && p.every((v) => isNum(v) && v >= 0);
const isTrack = (t: unknown) =>
  isObj(t) && TRACK_KINDS.includes(t.kind as string) && isNum(t.value) && t.value >= 0;

function checkLayout(l: unknown, at: string): string | null {
  if (!isObj(l) || (l.type !== 'flex' && l.type !== 'grid')) {
    return `${at} has an invalid layout type. Use flex or grid.`;
  }
  if (!isGap(l.gap)) return `${at} has an invalid layout gap.`;
  if (!isPadding(l.padding)) return `${at} has invalid layout padding.`;
  if (l.type === 'flex') {
    if (!FLEX_DIRS.includes(l.direction as string)) return `${at} has an invalid layout direction.`;
    if (typeof l.wrap !== 'boolean') return `${at} has an invalid layout wrap setting.`;
    if (!FLEX_ALIGN.includes(l.alignItems as string)) return `${at} has an invalid layout alignment.`;
    if (!FLEX_JUSTIFY.includes(l.justifyContent as string)) return `${at} has an invalid layout justify setting.`;
    if (!FLEX_CONTENT.includes(l.alignContent as string)) return `${at} has an invalid layout align content.`;
    return null;
  }
  for (const k of ['columns', 'rows']) {
    const tracks = l[k];
    if (!Array.isArray(tracks) || tracks.length === 0 || tracks.length > 50 || !tracks.every(isTrack)) {
      return `${at} has invalid layout ${k}.`;
    }
  }
  if (!FLEX_ALIGN.includes(l.justifyItems as string) || !FLEX_ALIGN.includes(l.alignItems as string)) {
    return `${at} has an invalid layout item alignment.`;
  }
  return null;
}

function checkLayoutItem(li: unknown, at: string): string | null {
  if (!isObj(li)) return `${at} has an invalid layout item.`;
  if (!SIZING.includes(li.sizingH as string) || !SIZING.includes(li.sizingV as string)) {
    return `${at} has an invalid sizing mode. Use fixed, fill or hug.`;
  }
  if (typeof li.absolute !== 'boolean') return `${at} has an invalid absolute position flag.`;
  for (const k of ['minW', 'maxW', 'minH', 'maxH']) {
    if (li[k] !== undefined && (!isNum(li[k]) || (li[k] as number) < 0)) return `${at} has an invalid ${k}.`;
  }
  if (li.alignSelf !== undefined && !ALIGN_SELF.includes(li.alignSelf as string)) {
    return `${at} has an invalid align self.`;
  }
  const g = li.grid;
  if (g !== undefined) {
    if (!isObj(g)) return `${at} has an invalid grid cell.`;
    for (const k of ['column', 'row', 'columnSpan', 'rowSpan']) {
      const v = g[k];
      if (!isNum(v) || !Number.isInteger(v) || v < 1) {
        return `${at} has an invalid grid ${k}. Cell and span values start at 1 (span).`;
      }
    }
  }
  return null;
}

const MOTION_MAX_MS = 60000;
const MOTION_MAX_ITERATIONS = 100;
const MOTION_TRIGGERS = ['load', 'click', 'hover', 'focus', 'press', 'after'];
const MOTION_CURVES = ['linear', 'ease', 'ease-in', 'ease-out', 'ease-in-out'];
const MOTION_DIRECTIONS = ['normal', 'reverse', 'alternate'];
const inMs = (v: unknown, min: number) => isNum(v) && v >= min && v <= MOTION_MAX_MS;

function curveOk(c: unknown): boolean {
  if (typeof c === 'string') return MOTION_CURVES.includes(c);
  if (!isObj(c)) return false;
  if (c.type === 'cubic') {
    return [c.x1, c.y1, c.x2, c.y2].every(isNum) &&
      (c.x1 as number) >= 0 && (c.x1 as number) <= 1 && (c.x2 as number) >= 0 && (c.x2 as number) <= 1;
  }
  return c.type === 'spring' && isNum(c.stiffness) && c.stiffness > 0 && isNum(c.mass) && c.mass > 0 &&
    isNum(c.damping) && c.damping >= 0;
}

/** Optional timing fields shared by motions and named presets. */
function checkTiming(m: Obj, at: string): string | null {
  if (m.duration !== undefined && (!inMs(m.duration, 1))) return `${at} needs a duration from 1 to ${MOTION_MAX_MS} ms.`;
  for (const k of ['delay', 'stagger']) {
    if (m[k] !== undefined && !inMs(m[k], 0)) return `${at} needs a ${k} from 0 to ${MOTION_MAX_MS} ms.`;
  }
  if (m.iterations !== undefined &&
      (!Number.isInteger(m.iterations) || (m.iterations as number) < 1 || (m.iterations as number) > MOTION_MAX_ITERATIONS)) {
    return `${at} can repeat 1 to ${MOTION_MAX_ITERATIONS} times.`;
  }
  if (m.direction !== undefined && !MOTION_DIRECTIONS.includes(m.direction as string)) return `${at} has an unknown direction.`;
  if (m.easing !== undefined && !curveOk(m.easing)) return `${at} has an invalid curve.`;
  return null;
}

function motionValueOk(property: string, v: unknown): boolean {
  switch (property) {
    case 'opacity': return isNum(v) && v >= 0 && v <= 1;
    case 'scale': return isNum(v) && v >= 0;
    case 'rotate': return isNum(v);
    case 'translate': return Array.isArray(v) && v.length === 2 && v.every(isNum);
    case 'fill': return typeof v === 'string' && HEX_RE.test(v);
    case 'visible': return typeof v === 'boolean';
    default: return false;
  }
}

/**
 * Board motion: stable ids, ordered keys, typed values, bounded loops, no `after` cycles. A track or trigger that
 * points at a deleted layer or motion stays valid so normal editing never fails; the web evaluator reports it.
 */
function checkMotion(board: Obj, at: string): string | null {
  const list = board.motion;
  if (!Array.isArray(list) || list.length > 200) return `${at} has an invalid motion list.`;
  const after = new Map<string, string>();
  const seen = new Set<string>();
  for (const m of list) {
    if (!isObj(m) || typeof m.id !== 'string' || !m.id || typeof m.name !== 'string') {
      return `${at} has a motion without an id or name.`;
    }
    const where = `Motion "${m.name}" on ${at.toLowerCase()}`;
    if (seen.has(m.id)) return `${where} reuses the id "${m.id}".`;
    seen.add(m.id);
    const tr = m.trigger;
    if (!isObj(tr) || !MOTION_TRIGGERS.includes(tr.kind as string)) return `${where} has an unknown trigger.`;
    if (tr.kind === 'after') {
      if (typeof tr.motionId !== 'string') return `${where} must name the motion it waits for.`;
      after.set(m.id, tr.motionId);
    } else if (tr.kind !== 'load' && typeof tr.sourceId !== 'string') {
      return `${where} must name the layer that starts it.`;
    }
    if (m.presetId !== undefined && typeof m.presetId !== 'string') return `${where} has an invalid preset.`;
    const timing = checkTiming(m, where);
    if (timing) return timing;
    if (!Array.isArray(m.tracks) || m.tracks.length > 200) return `${where} has invalid tracks.`;
    const pairs = new Set<string>();
    for (const t of m.tracks) {
      if (!isObj(t) || typeof t.id !== 'string' || typeof t.targetId !== 'string') return `${where} has a track without ids.`;
      const pair = `${t.targetId}|${String(t.property)}`;
      if (pairs.has(pair)) return `${where} animates ${String(t.property)} of one layer twice.`;
      pairs.add(pair);
      const keys = t.keyframes;
      if (!Array.isArray(keys) || keys.length < 1 || keys.length > 100) return `${where} needs 1 to 100 keys per track.`;
      let last = -1;
      for (const k of keys) {
        if (!isObj(k) || !isNum(k.offset) || k.offset < 0 || k.offset > 1 || k.offset <= last) {
          return `${where} keys must be in time order between start and end.`;
        }
        last = k.offset;
        if (!motionValueOk(String(t.property), k.value)) return `${where} has an invalid ${String(t.property)} key.`;
        if (k.easing !== undefined && !curveOk(k.easing)) return `${where} has an invalid curve.`;
      }
    }
  }
  for (const [id, target] of after) {
    const path = new Set<string>();
    for (let cur: string | undefined = id; cur !== undefined; cur = after.get(cur)) {
      if (path.has(cur)) return `Motions on ${at.toLowerCase()} start each other in a loop.`;
      path.add(cur);
    }
  }
  return null;
}

function checkPresets(list: unknown): string | null {
  if (!Array.isArray(list) || list.length > 500) return 'Motion presets must be a list.';
  const seen = new Set<string>();
  for (const p of list) {
    if (!isObj(p) || typeof p.id !== 'string' || !p.id || typeof p.name !== 'string') return 'A motion preset needs an id and a name.';
    if (seen.has(p.id)) return `Motion preset id "${p.id}" is used twice.`;
    seen.add(p.id);
    const err = checkTiming(p, `Motion preset "${p.name}"`);
    if (err) return err;
  }
  return null;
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
  const effects = checkEffects(n, at);
  if (effects) return effects;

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

  const container = type === 'board' || type === 'group' || type === 'bool';
  if (n.children !== undefined && !container) {
    return `${at} cannot have children. Only boards, groups and boolean shapes can.`;
  }
  if (n.clip !== undefined && (type !== 'board' || typeof n.clip !== 'boolean')) {
    return `${at} has an invalid clip setting.`;
  }

  if (n.layout !== undefined) {
    if (type !== 'board') return `${at} cannot have a layout. Only boards can.`;
    const err = checkLayout(n.layout, at);
    if (err) return err;
  }
  if (n.motion !== undefined) {
    if (type !== 'board') return `${at} cannot have motion. Only boards can.`;
    const err = checkMotion(n, at);
    if (err) return err;
  }
  if (n.sizing !== undefined) {
    const sz = n.sizing;
    if (!isObj(sz) || !['fixed', 'hug'].includes(sz.h as string) || !['fixed', 'hug'].includes(sz.v as string)) {
      return `${at} has an invalid board sizing.`;
    }
    if ((sz.h === 'hug' || sz.v === 'hug') && n.layout === undefined) {
      return `${at} can only use Hug when it has a layout.`;
    }
  }
  if (n.layoutItem !== undefined) {
    const err = checkLayoutItem(n.layoutItem, at);
    if (err) return err;
  }
  if (n.constraints !== undefined) {
    const c = n.constraints;
    if (!isObj(c) || !CONSTRAINT_H.includes(c.h as string) || !CONSTRAINT_V.includes(c.v as string)) {
      return `${at} has invalid constraints.`;
    }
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
    if (!['left', 'center', 'right', 'justify'].includes(t.align as string)) {
      return `${at} has an invalid text alignment.`;
    }
    if (typeof t.color !== 'string' || !HEX_RE.test(t.color)) {
      return `${at} has an invalid text color. Use #RRGGBB.`;
    }
    if (!['width', 'height', 'fixed'].includes(t.autoSize as string)) {
      return `${at} has an invalid text size mode.`;
    }
    const rich = checkRichText(t, at);
    if (rich) return rich;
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
    if (!imagePositionOk(im.position)) return `${at} has an invalid image position. Use 50% 50%.`;
  } else if (n.image !== undefined) {
    return `${at} cannot have image settings.`;
  }

  if (type === 'path') {
    const p = n.path;
    if (
      !isObj(p) ||
      typeof p.d !== 'string' ||
      !PATH_D_RE.test(p.d) ||
      !p.d.trimStart().startsWith('M')
    ) {
      return `Path node "${id}" has invalid path data. Use M, L, C and Z commands only.`;
    }
    if (typeof p.closed !== 'boolean') return `${at} has an invalid path closed flag.`;
    if (p.fillRule !== 'nonzero' && p.fillRule !== 'evenodd') {
      return `${at} has an invalid path fill rule.`;
    }
  } else if (n.path !== undefined) {
    return `${at} cannot have path settings.`;
  }

  if (type === 'bool') {
    const b = n.bool;
    if (!isObj(b) || !BOOL_OPS.includes(b.op as string)) {
      return `Boolean shape "${id}" has an invalid operation.`;
    }
    if (typeof b.d !== 'string' || (b.d !== '' && !PATH_D_RE.test(b.d))) {
      return `Boolean shape "${id}" has invalid path data.`;
    }
    if (!Array.isArray(n.children) || n.children.length < 1) {
      return `Boolean shape "${id}" needs at least one child shape.`;
    }
    for (const c of n.children) {
      if (!isObj(c) || !BOOL_CHILD_TYPES.includes(c.type as string)) {
        return 'Boolean shapes work with rectangles, ellipses and paths only.';
      }
    }
  } else if (n.bool !== undefined) {
    return `${at} cannot have boolean settings.`;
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
  if (doc.motionPresets !== undefined) {
    const err = checkPresets(doc.motionPresets);
    if (err) return err;
  }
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
  assert(msg({ schema: 1, nodes: [base('r', 'rect', { blend: 'url(x)' })] }).includes('blend'), 'effects are checked');
  assert(msg({ schema: 1, nodes: [base('t', 'text', { text: { ...text, runs: [{ text: 1 }] } })] }).includes('run'), 'runs are checked');
  const many = Array.from({ length: 5001 }, (_, i) => base(`n${i}`, 'rect'));
  assert(msg({ schema: 1, nodes: many }).includes('5000'), 'node count');
  let deep: Obj = base('d0', 'group', { children: [] });
  for (let i = 1; i < 21; i += 1) deep = base(`d${i}`, 'group', { children: [deep] });
  assert(msg({ schema: 1, nodes: [deep] }).includes('depth'), 'depth 21');
  const path = (d: string) => ({ d, closed: true, fillRule: 'nonzero' });
  assert(
    validateDesignDoc({ schema: 1, nodes: [base('p', 'path', { path: path('M 0 0 L 10 0 C 1 2 3 4 5 6 Z') })] }) === null,
    'valid path',
  );
  assert(
    msg({ schema: 1, nodes: [base('p', 'path', { path: path('Q 1 2') })] }).includes('path'),
    'bad path d',
  );
  const rect = base('r1', 'rect');
  assert(
    validateDesignDoc({
      schema: 1,
      nodes: [base('bo', 'bool', { bool: { op: 'union', d: '' }, children: [rect] })],
    }) === null,
    'valid bool',
  );
  assert(
    msg({
      schema: 1,
      nodes: [base('bo', 'bool', { bool: { op: 'union', d: '' }, children: [base('t', 'text', { text })] })],
    }).includes('Boolean'),
    'bool text child',
  );
  const flex = {
    type: 'flex', direction: 'row', wrap: false, gap: { row: 0, column: 16 },
    padding: [24, 24, 24, 24], alignItems: 'start', justifyContent: 'start', alignContent: 'start',
  };
  const lay = (extra: Obj, kid: Obj = {}) => ({
    schema: 1,
    nodes: [base('b', 'board', { children: [base('r', 'rect', kid)], ...extra })],
  });
  assert(validateDesignDoc(lay({ layout: flex }, { layoutItem: { sizingH: 'fill', sizingV: 'fixed', absolute: false } })) === null, 'valid flex');
  assert(msg(lay({ layout: { ...flex, type: 'stack' } })).includes('layout'), 'bad layout type');
  assert(
    msg(lay({ layout: flex }, { layoutItem: { sizingH: 'fixed', sizingV: 'fixed', absolute: false, grid: { column: 1, row: 1, columnSpan: 0, rowSpan: 1 } } })).includes('span'),
    'span 0',
  );
  assert(msg(lay({ sizing: { h: 'fixed', v: 'hug' } })).includes('Hug'), 'hug without layout');
  assert(validateDesignDoc(lay({ layout: flex, sizing: { h: 'fixed', v: 'hug' } })) === null, 'hug with layout');
  assert(msg(lay({}, { constraints: { h: 'middle', v: 'top' } })).includes('constraints'), 'bad constraint');
  assert(validateDesignDoc(lay({}, { constraints: { h: 'right', v: 'top' } })) === null, 'good constraint');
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

  const fadeMotion = (extra: Obj = {}): Obj => ({
    id: 'm1', name: 'Fade', trigger: { kind: 'load' }, duration: 400,
    tracks: [{ id: 't1', targetId: 'r', property: 'opacity', keyframes: [{ offset: 0, value: 0 }, { offset: 1, value: 1 }] }],
    ...extra,
  });
  const animated = (motion: unknown, extra: Obj = {}) => ({
    schema: 1, nodes: [base('b', 'board', { children: [base('r', 'rect')], motion })], ...extra,
  });
  assert(validateDesignDoc(animated([fadeMotion({ easing: { type: 'spring', stiffness: 170, damping: 12, mass: 1 } })])) === null, 'valid motion');
  const legacy = lay({ interaction: { kind: 'button', duration: 150, easing: 'ease' } });
  assert(validateDesignDoc(legacy) === null && JSON.stringify(JSON.parse(JSON.stringify(legacy))) === JSON.stringify(legacy), 'duration-only interaction round-trips');
  const motionDoc = animated([fadeMotion()], { motionPresets: [{ id: 'p', name: 'Quick', duration: 200 }] });
  assert(JSON.stringify(JSON.parse(JSON.stringify(motionDoc))) === JSON.stringify(motionDoc), 'motion round-trips');
  assert(validateDesignDoc(motionDoc) === null, 'motion presets valid');
  assert(msg(animated([fadeMotion({ iterations: 0 })])).includes('repeat'), 'unbounded repeat');
  assert(msg(animated([fadeMotion({ duration: Infinity })])).includes('duration'), 'infinite duration');
  assert(msg(animated([fadeMotion({ easing: { type: 'cubic', x1: 2, y1: 0, x2: 0, y2: 1 } })])).includes('curve'), 'bad curve');
  assert(validateDesignDoc(animated([fadeMotion({ tracks: [{ id: 't', targetId: 'gone', property: 'opacity', keyframes: [{ offset: 0, value: 0 }] }] })])) === null, 'deleted target stays saveable');
  assert(msg(animated([fadeMotion({ tracks: [{ id: 't', targetId: 'r', property: 'opacity', keyframes: [{ offset: 1, value: 0 }, { offset: 0.5, value: 1 }] }] })])).includes('order'), 'key order');
  assert(msg(animated([fadeMotion({ tracks: [{ id: 't', targetId: 'r', property: 'fill', keyframes: [{ offset: 0, value: 'red' }] }] })])).includes('fill'), 'value type');
  assert(
    msg(animated([fadeMotion({ id: 'x', trigger: { kind: 'after', motionId: 'y' } }), fadeMotion({ id: 'y', trigger: { kind: 'after', motionId: 'x' } })])).includes('loop'),
    'after cycle',
  );
  assert(msg(animated([fadeMotion({ trigger: { kind: 'click' } })])).includes('starts it'), 'click without source');
  assert(msg({ schema: 1, nodes: [base('r', 'rect', { motion: [] })] }).includes('Only boards'), 'motion on rect');
  assert(msg(animated([], { motionPresets: [{ id: 'p', name: 'P', iterations: 1000 }] })).includes('repeat'), 'preset bounds');

  const png = Buffer.alloc(32);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png);
  png.writeUInt32BE(640, 16);
  png.writeUInt32BE(480, 20);
  const info = detectImage(png);
  assert(info?.mime === 'image/png' && info.width === 640 && info.height === 480, 'png header');
  assert(detectImage(Buffer.from('%PDF-1.4 not an image')) === null, 'pdf rejected');
  console.log('design self-check OK');
}
