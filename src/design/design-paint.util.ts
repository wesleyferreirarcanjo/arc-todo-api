type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

const HEX_RE = /^#[0-9a-fA-F]{6}$/;
const NUM = '-?(?:\\d+\\.?\\d*|\\.\\d+)(?:e-?\\d+)?';
const LEN = `${NUM}(?:px|%)?`;
const BLENDS = [
  'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn', 'hard-light',
  'soft-light', 'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity', 'plus-lighter',
];
const FILTER_FN = `(?:(?:blur|brightness|contrast|saturate|grayscale|sepia|invert|opacity|hue-rotate)\\(${NUM}(?:px|%|deg)?\\)|drop-shadow\\((?:rgba?\\([\\d., %/]+\\) ?|#[0-9a-fA-F]{6} ?)?(?:${NUM}(?:px)? ?){2,3}\\))`;
const FILTER_RE = new RegExp(`^${FILTER_FN}(?: ${FILTER_FN})*$`);
const ROUND = `(?: round ${LEN}(?: ${LEN}){0,3}(?: / ${LEN}(?: ${LEN}){0,3})?)?`;
const CLIP_RE = new RegExp(
  `^(?:inset\\(${LEN}(?: ${LEN}){0,3}${ROUND}\\)|circle\\(${LEN}(?: at ${LEN} ${LEN})?\\)|ellipse\\(${LEN} ${LEN}(?: at ${LEN} ${LEN})?\\)|polygon\\((?:(?:evenodd|nonzero), ?)?${LEN} ${LEN}(?:, ?${LEN} ${LEN}){2,}\\))$`,
);
const POSITION_RE = new RegExp(`^${LEN} ${LEN}$`);
const PAINT_CHARS = /^[a-zA-Z0-9#.,%() +/-]+$/;
const PAINT_FN = /^(?:(?:repeating-)?(?:linear|radial|conic)-gradient|rgba?|hsla?|oklab|oklch|lab|lch|color)$/;
const SETTINGS_RE = /^"[\x21\x23-\x5b\x5d-\x7e]{4}" -?\d+(?:\.\d+)?(?:, ?"[\x21\x23-\x5b\x5d-\x7e]{4}" -?\d+(?:\.\d+)?){0,31}$/;
const LINES = ['underline', 'line-through', 'overline'];
const LINE_STYLES = ['solid', 'double', 'dotted', 'dashed', 'wavy'];
export const DESIGN_MAX_RUNS = 500;

/** Gradients and shadows: computed paint values only, never URLs or other functions. */
export function paintOk(v: unknown): boolean {
  if (typeof v !== 'string' || v.length > 8192 || !PAINT_CHARS.test(v) || v.includes('/*')) return false;
  return [...v.matchAll(/([\w-]+) *\(/g)].every((m) => PAINT_FN.test(m[1]));
}

/** An update merges, so null is how a field is cleared. */
const absent = (v: unknown) => v === undefined || v === null;
const matches = (re: RegExp, v: unknown) => typeof v === 'string' && v.length <= 4096 && re.test(v);

/** How a layer is composited: blending, filters, clipping and 2D transforms. */
export function checkEffects(n: Obj, at: string): string | null {
  if (!absent(n.blend) && !BLENDS.includes(n.blend as string)) return `${at} has an unknown blend mode.`;
  for (const k of ['filter', 'backdropFilter']) {
    if (!absent(n[k]) && !matches(FILTER_RE, n[k])) return `${at} has an invalid ${k}. Use values such as blur(8px).`;
  }
  if (!absent(n.clipPath) && !matches(CLIP_RE, n.clipPath)) {
    return `${at} has an invalid clipPath. Use inset, circle, ellipse or polygon.`;
  }
  if (!absent(n.matrix) && !(Array.isArray(n.matrix) && n.matrix.length === 4 && n.matrix.every(isNum))) {
    return `${at} has an invalid matrix. Use four numbers.`;
  }
  if (!absent(n.isolate) && typeof n.isolate !== 'boolean') return `${at} has an invalid isolate flag.`;
  return null;
}

function checkStyle(t: Obj, at: string): string | null {
  if (!absent(t.italic) && typeof t.italic !== 'boolean') return `${at} has an invalid italic flag.`;
  const d = t.decoration;
  if (!absent(d)) {
    if (!isObj(d) || !LINES.includes(d.line as string)) return `${at} has an invalid text decoration line.`;
    if (!absent(d.color) && !matches(HEX_RE, d.color)) return `${at} has an invalid text decoration color. Use #RRGGBB.`;
    if (!absent(d.style) && !LINE_STYLES.includes(d.style as string)) return `${at} has an invalid text decoration style.`;
    for (const k of ['thickness', 'offset']) if (!absent(d[k]) && !isNum(d[k])) return `${at} has an invalid text decoration ${k}.`;
  }
  if (!absent(t.shadow) && !paintOk(t.shadow)) return `${at} has an invalid text shadow.`;
  if (!absent(t.outline) && !(isObj(t.outline) && matches(HEX_RE, t.outline.color) && isNum(t.outline.width) && t.outline.width >= 0)) {
    return `${at} has an invalid text outline.`;
  }
  for (const k of ['features', 'variation']) {
    if (!absent(t[k]) && !matches(SETTINGS_RE, t[k])) return `${at} has invalid font ${k}. Use "ss01" 1.`;
  }
  return null;
}

/**
 * Optional text styling. `runs` restyle parts of `content` and hold the same characters; a layer whose
 * content was edited without its runs stays valid, and the editor then draws the plain content.
 */
export function checkRichText(t: Obj, at: string): string | null {
  const own = checkStyle(t, at);
  if (own) return own;
  if (absent(t.runs)) return null;
  if (!Array.isArray(t.runs) || t.runs.length > DESIGN_MAX_RUNS) return `${at} has invalid text runs (${DESIGN_MAX_RUNS} at most).`;
  for (const r of t.runs) {
    if (!isObj(r) || typeof r.text !== 'string') return `${at} has a text run without text.`;
    const err = checkStyle(r, at);
    if (err) return err;
    if (!absent(r.color) && !matches(HEX_RE, r.color)) return `${at} has an invalid run color. Use #RRGGBB.`;
    if (!absent(r.background) && !matches(HEX_RE, r.background)) return `${at} has an invalid run background. Use #RRGGBB.`;
    if (!absent(r.gradient) && !paintOk(r.gradient)) return `${at} has an invalid run gradient.`;
    if (!absent(r.fontFamily) && typeof r.fontFamily !== 'string') return `${at} has an invalid run font.`;
    if (!absent(r.fontSize) && !(isNum(r.fontSize) && r.fontSize > 0)) return `${at} has an invalid run font size.`;
    if (!absent(r.fontWeight) && !(isNum(r.fontWeight) && r.fontWeight >= 1 && r.fontWeight <= 1000)) return `${at} has an invalid run font weight.`;
    if (!absent(r.letterSpacing) && !isNum(r.letterSpacing)) return `${at} has an invalid run letter spacing.`;
    if (!absent(r.script) && !['sub', 'super'].includes(r.script as string)) return `${at} has an invalid run script.`;
  }
  return null;
}

export const imagePositionOk = (v: unknown) => absent(v) || matches(POSITION_RE, v);

// ---------- Project fonts ----------

export const MAX_FONT_BYTES = 5 * 1024 * 1024;
export const MAX_FONTS = 300;

export interface DesignFontFace {
  family: string;
  /** One weight, or the range of a variable font: `100 900`. */
  weight: string;
  style: 'normal' | 'italic';
  /** Characters this file covers; web fonts are often split by alphabet. */
  unicode_range?: string;
}

export function detectFont(buf: Buffer): string | null {
  const tag = buf.subarray(0, 4);
  const s = tag.toString('latin1');
  if (s === 'wOF2') return 'font/woff2';
  if (s === 'wOFF') return 'font/woff';
  if (s === 'OTTO') return 'font/otf';
  if (s === 'true' || tag.equals(Buffer.from([0, 1, 0, 0]))) return 'font/ttf';
  return null;
}

export function fontFace(input: Obj): DesignFontFace | string {
  const family = typeof input.family === 'string' ? input.family.trim() : '';
  if (!family || family.length > 100 || /["'\\;{}<>\x00-\x1f]/.test(family)) return 'Give the font a family name without quotes.';
  const weight = String(input.weight ?? '400').trim();
  const parts = weight.split(' ').map(Number);
  if (parts.length > 2 || parts.some((w) => !(w >= 1 && w <= 1000)) || parts[1] < parts[0]) {
    return 'Use a font weight from 1 to 1000, or a range such as 100 900.';
  }
  const style = input.style ?? 'normal';
  if (style !== 'normal' && style !== 'italic') return 'Font style is normal or italic.';
  const range = input.unicode_range;
  if (!absent(range) && !(typeof range === 'string' && range.length <= 4000 && /^U\+[0-9A-Fa-f?]+(?:-[0-9A-Fa-f]+)?(?:, ?U\+[0-9A-Fa-f?]+(?:-[0-9A-Fa-f]+)?)*$/i.test(range))) {
    return 'The unicode range is not valid.';
  }
  return { family, weight: parts.join(' '), style, ...(range ? { unicode_range: range as string } : {}) };
}

export const sameFace = (a: DesignFontFace, b: DesignFontFace) =>
  a.family === b.family && a.weight === b.weight && a.style === b.style && (a.unicode_range ?? '') === (b.unicode_range ?? '');

if (require.main === module) {
  const assert = (cond: boolean, msg: string) => {
    if (!cond) throw new Error(`design paint self-check failed: ${msg}`);
  };
  const fx = (n: Obj) => checkEffects(n, 'Layer');
  for (const n of [
    { blend: 'multiply' }, { filter: 'blur(8px) saturate(1.2)' }, { backdropFilter: 'blur(12.5px)' },
    { filter: 'drop-shadow(rgba(0, 0, 0, 0.3) 0px 4px 8px)' }, { clipPath: 'polygon(0% 0%, 100% 0px, 50% 100%)' },
    { clipPath: 'inset(0px 10px round 8px)' }, { clipPath: 'circle(50% at 50% 50%)' }, { matrix: [1, 0, 0.2, 1] }, { isolate: true, blend: null }, {},
  ]) assert(fx(n) === null, JSON.stringify(n));
  for (const n of [
    { blend: 'url(x)' }, { filter: 'url(#a)' }, { filter: 'blur(1px); color: red' }, { backdropFilter: 'blur(var(--x))' },
    { clipPath: 'url(https://a.b)' }, { clipPath: 'polygon(0 0)' }, { matrix: [1, 0, 0] }, { matrix: [1, 0, 0, NaN] }, { isolate: 'yes' },
  ]) assert(fx(n) !== null, 'refused ' + JSON.stringify(n));
  const tx = (t: Obj) => checkRichText(t, 'Text');
  assert(tx({}) === null, 'plain text');
  assert(tx({ italic: true, decoration: { line: 'underline', color: '#112233', offset: 2 }, shadow: 'rgb(0, 0, 0) 0px 1px 2px', outline: { color: '#000000', width: 1 },
    features: '"ss01" 1, "cv11" 1', variation: '"SOFT" 50, "opsz" 14.5', runs: [{ text: 'a', italic: true, color: '#ABCDEF', gradient: 'linear-gradient(90deg, rgb(1, 2, 3), #FFFFFF)', script: 'super' }, { text: 'b' }] }) === null, 'rich text');
  for (const t of [{ italic: 1 }, { decoration: { line: 'blink' } }, { shadow: 'url(x)' }, { outline: { color: 'red', width: 1 } }, { features: 'ss01' }, { variation: '"SOFT" 1; x' },
    { runs: 'x' }, { runs: [{}] }, { runs: [{ text: 'a', color: 'red' }] }, { runs: [{ text: 'a', gradient: 'image-set(x)' }] }, { runs: [{ text: 'a', fontSize: 0 }] }]) {
    assert(tx(t) !== null, 'refused ' + JSON.stringify(t));
  }
  assert(imagePositionOk('50% 20px') && !imagePositionOk('top; x'), 'picture position');
  assert(detectFont(Buffer.from('wOF2....')) === 'font/woff2' && detectFont(Buffer.from([0, 1, 0, 0, 0])) === 'font/ttf' && detectFont(Buffer.from('<svg>')) === null, 'font bytes');
  const face = fontFace({ family: ' Fraunces ', weight: '100 900', style: 'italic', unicode_range: 'U+0000-00FF, U+0131' });
  assert(typeof face === 'object' && face.family === 'Fraunces' && face.weight === '100 900', 'font face');
  for (const f of [{ family: '' }, { family: 'a"b' }, { family: 'A', weight: 'bold' }, { family: 'A', weight: '900 100' }, { family: 'A', style: 'oblique' }, { family: 'A', unicode_range: 'x' }]) {
    assert(typeof fontFace(f) === 'string', 'refused ' + JSON.stringify(f));
  }
  console.log('design paint self-check OK');
}
