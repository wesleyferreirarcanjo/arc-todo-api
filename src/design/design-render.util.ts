import { createHash } from 'crypto';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Bumped whenever the web renderer or capture changes pixels, so cached images are not reused. */
export const DESIGN_RENDERER_VERSION = '2';
export const DESIGN_RENDER_MAX_W = 4096;
export const DESIGN_RENDER_MAX_H = 8192;

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface NodeGeometry extends Box {
  id: string;
  sig: string;
}

export const sha = (s: string) =>
  createHash('sha256').update(s).digest('hex').slice(0, 16);

/** Component ids (transitively through component trees) and image asset ids a subtree needs. */
export function collectRefs(
  root: unknown,
  components: Map<string, { tree: unknown }>,
): { componentIds: string[]; assetIds: string[]; fontFamilies: string[]; missingComponentIds: string[] } {
  const fonts = new Set<string>();
  const comps = new Set<string>();
  const assets = new Set<string>();
  const missing = new Set<string>();
  const visit = (n: unknown) => {
    if (!isObj(n)) return;
    if (isObj(n.image) && typeof n.image.assetId === 'string') assets.add(n.image.assetId);
    if (isObj(n.text)) {
      const runs = Array.isArray(n.text.runs) ? n.text.runs : [];
      for (const t of [n.text, ...runs]) if (isObj(t) && typeof t.fontFamily === 'string') fonts.add(t.fontFamily);
    }
    if (Array.isArray(n.variants)) for (const v of n.variants) if (isObj(v) && isObj(v.changes)) Object.values(v.changes).forEach(visit);
    if (typeof n.componentId === 'string' && !comps.has(n.componentId)) {
      comps.add(n.componentId);
      const c = components.get(n.componentId);
      if (c) visit(c.tree);
      else missing.add(n.componentId);
    }
    if (isObj(n.overrides)) Object.values(n.overrides).forEach(visit);
    if (Array.isArray(n.children)) n.children.forEach(visit);
  };
  visit(root);
  return {
    componentIds: [...comps].filter((id) => !missing.has(id)),
    assetIds: [...assets],
    fontFamilies: [...fonts],
    missingComponentIds: [...missing],
  };
}

/** Saved revision of one board: page version plus the change stamps of every component it uses. */
export function boardRevision(
  pageVersion: number,
  deps: { id: string; updatedAt: Date | string }[],
): string {
  const stamp = deps
    .map((d) => `${d.id}@${new Date(d.updatedAt).toISOString()}`)
    .sort()
    .join(',');
  return `${pageVersion}.${sha(stamp).slice(0, 8)}`;
}

export interface OutlineNode {
  id: string;
  name: string;
  type: string;
  /** x, y, w, h as saved (relative to the parent board). */
  box: [number, number, number, number];
  hidden?: true;
  text?: string;
  ref?: string;
  variant?: string;
  overrides?: number;
  main?: string;
  action?: string;
  layout?: string;
  children?: OutlineNode[];
  /** Children left out below the requested depth. */
  more?: number;
}

const round = (n: unknown) => (typeof n === 'number' ? Math.round(n * 10) / 10 : 0);

/**
 * Compact outline: ids, names, hierarchy and saved bounds. Copies stay one line (component id,
 * variant, override count); styles, image data and default properties are left out.
 */
export function outlineNodes(nodes: unknown[], depth = 64): OutlineNode[] {
  return nodes.filter(isObj).map((n) => {
    const out: OutlineNode = {
      id: String(n.id),
      name: String(n.name ?? ''),
      type: String(n.type),
      box: [round(n.x), round(n.y), round(n.w), round(n.h)],
    };
    if (n.visible === false) out.hidden = true;
    if (isObj(n.text) && typeof n.text.content === 'string') {
      out.text = n.text.content.length > 60 ? `${n.text.content.slice(0, 59)}…` : n.text.content;
    }
    if (typeof n.componentId === 'string') {
      out.ref = n.componentId;
      if (typeof n.variant === 'string') out.variant = n.variant;
      const count = isObj(n.overrides) ? Object.keys(n.overrides).length : 0;
      if (count) out.overrides = count;
    }
    if (typeof n.mainComponentId === 'string') out.main = n.mainComponentId;
    if (isObj(n.interaction)) out.action = String(n.interaction.kind);
    if (isObj(n.layout)) out.layout = String(n.layout.type);
    const kids = Array.isArray(n.children) ? n.children : [];
    if (kids.length && depth > 0) out.children = outlineNodes(kids, depth - 1);
    else if (kids.length) out.more = kids.length;
    return out;
  });
}

/** Region clamped to the board; null when nothing is left. */
export function clampRegion(region: Box, board: { w: number; h: number }): Box | null {
  const x = Math.max(0, Math.floor(region.x));
  const y = Math.max(0, Math.floor(region.y));
  const r = Math.min(board.w, Math.ceil(region.x + region.w));
  const b = Math.min(board.h, Math.ceil(region.y + region.h));
  return r > x && b > y ? { x, y, w: r - x, h: b - y } : null;
}

const same = (a: Box, b: Box) =>
  Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5 && Math.abs(a.w - b.w) < 0.5 && Math.abs(a.h - b.h) < 0.5;

/**
 * Layers that changed between two renders and the union of their old and new pixels. Removed
 * layers keep their old area; moved siblings count with both positions.
 */
export function diffGeometry(
  before: NodeGeometry[],
  after: NodeGeometry[],
): { changedIds: string[]; region: Box | null } {
  const old = new Map(before.map((n) => [n.id, n]));
  const now = new Map(after.map((n) => [n.id, n]));
  const changed: string[] = [];
  const boxes: Box[] = [];
  for (const [id, n] of now) {
    const p = old.get(id);
    if (p && p.sig === n.sig && same(p, n)) continue;
    changed.push(id);
    boxes.push(n);
    if (p) boxes.push(p);
  }
  for (const [id, p] of old) {
    if (!now.has(id)) {
      changed.push(id);
      boxes.push(p);
    }
  }
  if (!boxes.length) return { changedIds: [], region: null };
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  const r = Math.max(...boxes.map((b) => b.x + b.w));
  const btm = Math.max(...boxes.map((b) => b.y + b.h));
  return { changedIds: changed, region: { x, y, w: r - x, h: btm - y } };
}

/** Small insertion-ordered LRU; reads refresh an entry. */
export class Lru<V> {
  private readonly map = new Map<string, V>();
  constructor(private readonly max: number) {}
  get(key: string): V | undefined {
    const v = this.map.get(key);
    if (v !== undefined) {
      this.map.delete(key);
      this.map.set(key, v);
    }
    return v;
  }
  set(key: string, value: V): void {
    this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value as string);
  }
}

if (require.main === module) {
  const assert = (cond: boolean, msg: string) => {
    if (!cond) throw new Error(`design render self-check failed: ${msg}`);
  };
  const button = {
    id: 'b',
    type: 'board',
    children: [{ id: 'img', type: 'image', image: { assetId: 'a1' } }],
  };
  const card = {
    id: 'c',
    type: 'board',
    children: [{ id: 'i', type: 'instance', componentId: 'BTN' }],
  };
  const comps = new Map([
    ['BTN', { tree: button }],
    ['CARD', { tree: card }],
  ]);
  const refs = collectRefs(
    {
      id: 's',
      type: 'board',
      children: [
        { id: 'x', type: 'instance', componentId: 'CARD' },
        { id: 'y', type: 'instance', componentId: 'GONE' },
      ],
    },
    comps,
  );
  assert(refs.componentIds.sort().join() === 'BTN,CARD', 'transitive components');
  assert(refs.assetIds.join() === 'a1', 'assets inside components');
  const fonts = collectRefs({ text: { fontFamily: 'A', runs: [{ text: 'x', fontFamily: 'B' }] }, variants: [{ changes: { k: { text: { fontFamily: 'C' } } } }] }, comps);
  assert(fonts.fontFamilies.join() === 'A,B,C', 'fonts in text, runs and variants');
  assert(refs.missingComponentIds.join() === 'GONE', 'missing main');

  const t0 = new Date('2026-01-01T00:00:00Z');
  const r1 = boardRevision(3, [{ id: 'BTN', updatedAt: t0 }]);
  assert(r1 === boardRevision(3, [{ id: 'BTN', updatedAt: t0.toISOString() }]), 'stable revision');
  assert(r1 !== boardRevision(3, [{ id: 'BTN', updatedAt: new Date(1) }]), 'shared main edit changes revision');
  assert(r1 !== boardRevision(4, [{ id: 'BTN', updatedAt: t0 }]), 'page edit changes revision');

  const style = { fill: { color: '#FFFFFF', opacity: 1 }, stroke: null, radius: 0, rotation: 0, opacity: 1, locked: false };
  const doc = [
    {
      id: 's', type: 'board', name: 'Screen', x: 0, y: 0, w: 390, h: 800, visible: true, ...style,
      layout: { type: 'flex' },
      children: [
        { id: 'h', type: 'text', name: 'Title', x: 16, y: 16, w: 200, h: 22, visible: true, ...style,
          text: { content: 'Pricing', fontFamily: 'Figtree', fontSize: 16, color: '#111111' } },
        { id: 'x', type: 'instance', name: 'Card', x: 16, y: 60, w: 358, h: 120, visible: true, ...style,
          componentId: 'CARD', variant: 'Dark', overrides: { 'c/title': { text: { content: 'Pro' } } } },
        { id: 'p', type: 'image', name: 'Photo', x: 0, y: 200, w: 390, h: 200, visible: false, ...style,
          image: { assetId: 'a1', fit: 'cover' } },
      ],
    },
  ];
  const outline = outlineNodes(doc);
  const json = JSON.stringify(outline);
  assert(outline[0].children?.[1].ref === 'CARD' && outline[0].children?.[1].overrides === 1, 'copy stays one line');
  assert(outline[0].children?.[2].hidden === true && !json.includes('a1'), 'no image data');
  assert(!json.includes('#FFFFFF') && !json.includes('Figtree'), 'no styles');
  assert(json.length < JSON.stringify(doc).length / 2, `outline is compact (${json.length} vs ${JSON.stringify(doc).length} bytes)`);
  assert(outlineNodes(doc, 0)[0].more === 3 && !outlineNodes(doc, 0)[0].children, 'depth limit');

  assert(clampRegion({ x: -10, y: 5, w: 50, h: 10 }, { w: 30, h: 30 })?.w === 30, 'clamp left/right');
  assert(clampRegion({ x: 40, y: 0, w: 10, h: 10 }, { w: 30, h: 30 }) === null, 'outside board');

  const g = (id: string, x: number, sig = 's'): NodeGeometry => ({ id, x, y: 0, w: 10, h: 10, sig });
  assert(diffGeometry([g('a', 0), g('b', 20)], [g('a', 0), g('b', 20)]).region === null, 'identical');
  const moved = diffGeometry([g('a', 0), g('b', 20)], [g('a', 0), g('b', 40)]);
  assert(moved.changedIds.join() === 'b' && moved.region?.x === 20 && moved.region.w === 30, 'old and new pixels');
  const removed = diffGeometry([g('a', 0), g('b', 20)], [g('a', 0)]);
  assert(removed.changedIds.join() === 'b' && removed.region?.x === 20, 'removed keeps old area');
  const restyled = diffGeometry([g('i1', 0), g('i2', 50)], [g('i1', 0, 't'), g('i2', 50, 't')]);
  assert(restyled.changedIds.length === 2 && restyled.region?.w === 60, 'shared main edit refreshes both copies');

  const lru = new Lru<number>(2);
  lru.set('a', 1);
  lru.set('b', 2);
  lru.get('a');
  lru.set('c', 3);
  assert(lru.get('b') === undefined && lru.get('a') === 1, 'lru evicts least recent');
  console.log(`design render self-check OK (outline ${json.length} B vs doc ${JSON.stringify(doc).length} B)`);
}
