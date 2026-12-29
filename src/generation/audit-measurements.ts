import type { inspectAuditPage } from '../qa-worker/layout-check';
import { key, only, requireInput } from './plan';
import { sha } from './sources';

export type Probe = Awaited<ReturnType<typeof inspectAuditPage>>['probe'];
type ElementFact = Probe['elements'][number];
export type Bounds = ElementFact['bounds'];
export type Rule = { elementKey: string; property: keyof ElementFact['styles'] | 'contrast'; expected: string; rule: string };
export const properties = ['color','backgroundColor','fontSize','padding','gap','width','height','outlineStyle'];
export const safeText = (s: unknown, limit = 240) => typeof s === 'string' && s.trim().length > 0 &&
  s.length <= limit && !/[\x00-\x1f]|bearer\s|password\s*[:=]|secret\s*[:=]/i.test(s);

export function validateBounds(b: Bounds) {
  only(b, ['x','y','width','height']);
  requireInput([b.x,b.y,b.width,b.height].every(n => Number.isFinite(n) && n >= 0 && n <= 1) &&
    b.width > 0 && b.height > 0 && b.x + b.width <= 1.0000001 && b.y + b.height <= 1.0000001);
}

export function routeStatus(path: string, pages: {path: string}[], visited: boolean) {
  return !pages.some(p => p.path === path) ? 'blocked' : visited ? 'visited' : 'unvisited';
}

function luminance(color: string) {
  const rgb = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(color);
  if (!rgb) return;
  const [r,g,b] = rgb.slice(1).map(v => Number(v) / 255).map(v =>
    v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return r * 0.2126 + g * 0.7152 + b * 0.0722;
}

export function measure(probe: Probe, rules: Rule[]) {
  only(probe, ['elements','gaps','width','height','viewport','locale','sha256','findings']);
  requireInput(sha(probe.sha256) && Array.isArray(probe.elements) && probe.elements.length <= 400 &&
    Array.isArray(probe.findings) && probe.findings.length <= 128 && Array.isArray(probe.gaps) &&
    probe.gaps.length <= 20 && probe.gaps.every(key));
  const byKey = new Map<string, ElementFact>();
  const flags: {elementKey: string; bounds: Bounds; category: string; rule: string; expected: string;
    observed: string; rationale: string}[] = [];
  for (const el of probe.elements) {
    requireInput(el.variant === undefined || key(el.variant));
    only(el, ['variant','elementKey','role','bounds','target','styles']);
    only(el.styles, properties);
    requireInput(key(el.elementKey) && !byKey.has(el.elementKey) && key(el.role) &&
      typeof el.target === 'string' && /^(document|control-(-1|\d{1,8}))$/.test(el.target) &&
      Object.values(el.styles).every(v => v === '' || safeText(v, 100)));
    validateBounds(el.bounds);
    byKey.set(el.elementKey, el);
  }
  for (const f of probe.findings) {
    only(f, ['kind','target','expected','actual']);
    requireInput(['overflow','clipped','obstructed','keyboard','wrapping','visibility'].includes(f.kind) &&
      Number.isSafeInteger(f.expected) && Number.isSafeInteger(f.actual) && f.actual !== f.expected &&
      typeof f.target === 'string' && /^(document|(control|required)-\d{1,8})$/.test(f.target));
    const el = probe.elements.find(e => e.target === f.target);
    if (!el) { probe.gaps.push('unlocated-layout'); continue; }
    flags.push({ elementKey: el.elementKey, bounds: el.bounds, category: f.kind, rule: 'layout.' + f.kind,
      observed: String(f.actual), expected: String(f.expected), rationale: 'The control failed its viewport layout check.' });
  }
  for (const r of rules) {
    only(r, ['elementKey','property','expected','rule']);
    requireInput(key(r.elementKey) && key(r.rule) && safeText(r.expected, 100) &&
      [...properties, 'contrast'].includes(r.property));
    const el = byKey.get(r.elementKey);
    if (!el) { probe.gaps.push('unmatched-rule'); continue; }
    let actual;
    if (r.property === 'contrast') {
      const a = luminance(el.styles.color), b = luminance(el.styles.backgroundColor);
      requireInput(Number(r.expected) >= 1 && Number(r.expected) <= 21);
      if (a == null || b == null) { probe.gaps.push('unknown-contrast'); continue; }
      const ratio = (Math.max(a,b) + 0.05) / (Math.min(a,b) + 0.05);
      if (ratio >= Number(r.expected)) continue;
      actual = ratio.toFixed(3);
    } else {
      actual = el.styles[r.property];
      if (!actual) { probe.gaps.push('unobserved-style'); continue; }
      if (actual === r.expected) continue;
    }
    flags.push({ elementKey: r.elementKey, bounds: el.bounds, category: r.property, rule: r.rule,
      observed: actual, expected: r.expected, rationale: 'Computed style differs from the specified design rule.' });
  }
  return flags;
}

type Image = { width: number; height: number; data: Buffer };
// The pinned Playwright distribution already includes the PNG codec.
const { PNG } = require('playwright-core/lib/utilsBundle') as { PNG: {
  sync: { read(bytes: Buffer): Image; write(image: Image): Buffer };
} };
export function verifyImage(bytes: Buffer, width: number, height: number) {
  requireInput(Number.isSafeInteger(width) && Number.isSafeInteger(height) && width > 0 && height > 0 &&
    width <= 4096 && height <= 16384 && width * height <= 16_000_000 && bytes.length > 33 &&
    bytes.readUInt32BE(16) === width && bytes.readUInt32BE(20) === height && bytes[24] === 8 && bytes[28] === 0);
  try { return PNG.sync.read(bytes); } catch { throw Error('Invalid audit image'); }
}

export function renderEvidence(image: Image, bounds: Bounds) {
  validateBounds(bounds);
  const { width, height, data } = image;
  const marked = Buffer.from(data);
  const x = Math.floor(bounds.x * width), y = Math.floor(bounds.y * height);
  const right = Math.min(width, Math.ceil((bounds.x + bounds.width) * width));
  const bottom = Math.min(height, Math.ceil((bounds.y + bounds.height) * height));
  const w = right - x, h = bottom - y;
  requireInput(w > 0 && h > 0);
  const crop = Buffer.alloc(w * h * 4);
  for (let j = y; j < bottom; j++) {
    const start = (j * width + x) * 4;
    data.copy(crop, (j - y) * w * 4, start, start + w * 4);
    for (let i = x; i < right; i++) {
      const edge = Math.min(i - x, right - i - 1, j - y, bottom - j - 1);
      if (edge < 4) marked.writeUInt32BE(edge === 0 || edge === 3 ? 0x101010ff : 0xffdb00ff, (j * width + i) * 4);
    }
  }
  return { overview: PNG.sync.write({ width, height, data: marked }),
    crop: PNG.sync.write({ width: w, height: h, data: crop }) };
}
