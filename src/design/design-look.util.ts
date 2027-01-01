/** The look of a project, read from what its design draws most. Pure: shared by the service and its self-check. */
import * as assert from 'node:assert/strict';

export type DesignLook = {
  /** `#RRGGBB`. Null where the design does not show one clearly. */
  background: string;
  surface: string | null;
  text: string | null;
  accent: string | null;
  /** Corner of its buttons, in px. */
  radius: number | null;
  /** Corner and border of its cards. */
  card_radius: number | null;
  line: string | null;
  /** Font families of its titles and of everything else. */
  title_font: string | null;
  text_font: string | null;
};

type Node = Record<string, any>;
const HEX = /^#[0-9a-f]{6}$/i;

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
export function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
/** How far a color is from gray, 0 to 1. */
function strength(hex: string): number {
  const parts = rgb(hex);
  return (Math.max(...parts) - Math.min(...parts)) / 255;
}

const solid = (node: Node): string | null =>
  node.visible !== false && node.fill && node.fill.opacity >= 0.95 && HEX.test(node.fill.color) ? node.fill.color.toUpperCase() : null;

class Votes {
  private readonly counts = new Map<string, number>();
  add(key: string, weight = 1) {
    this.counts.set(key, (this.counts.get(key) ?? 0) + weight);
  }
  best(accepts: (key: string) => boolean = () => true): string | null {
    let found: string | null = null;
    for (const [key, n] of this.counts) if (accepts(key) && (!found || n > this.counts.get(found)!)) found = key;
    return found;
  }
}

function walk(node: Node, visit: (node: Node, siblings: Node[]) => void, siblings: Node[] = []) {
  if (!node || node.visible === false) return;
  visit(node, siblings);
  for (const child of node.children ?? []) walk(child, visit, node.children);
}

/** Text drawn over a plain box, beside it in the same parent. */
const labelOver = (box: Node, siblings: Node[]): Node | null =>
  siblings.find((other) => other.type === 'text' && HEX.test(other.text?.color ?? '') &&
    other.x >= box.x && other.y >= box.y && other.x + other.w <= box.x + box.w && other.y + other.h <= box.y + box.h) ?? null;

const cornerOf = (node: Node) => Math.round((Array.isArray(node.radius) ? Math.max(...node.radius) : node.radius) ?? 0);

/** Text drawn on a button: its own, or one or two boxes below. */
function labelOf(node: Node, depth = 2): Node | null {
  for (const child of node.children ?? []) {
    if (child.type === 'text' && HEX.test(child.text?.color ?? '')) return child;
    const inner = depth ? labelOf(child, depth - 1) : null;
    if (inner) return inner;
  }
  return null;
}

/** `boards` are the top boards of its screens, `trees` its components and the same boards. */
export function readLook(boards: Node[], trees: Node[]): DesignLook | null {
  const backgrounds = new Votes();
  for (const board of boards) {
    const color = solid(board);
    // A cutting of one part is not a page.
    if (color && board.w >= 320 && board.h >= 480) backgrounds.add(color, board.w * board.h);
  }
  const background = backgrounds.best();
  if (!background) return null;

  const surfaces = new Votes();
  const texts = new Votes();
  const accents = new Votes();
  const radii = new Map<string, Votes>();
  const cards = new Votes();
  const lines = new Votes();
  const titleFonts = new Votes();
  const textFonts = new Votes();
  for (const tree of trees) {
    walk(tree, (node, siblings) => {
      if (node.type === 'text') {
        const { fontFamily, fontSize, content } = node.text ?? {};
        if (fontFamily && fontSize >= 24) titleFonts.add(fontFamily);
        else if (fontFamily) textFonts.add(fontFamily, String(content ?? '').length);
        if (HEX.test(node.text?.color ?? '')) texts.add(node.text.color.toUpperCase(), String(node.text.content ?? '').length);
        return;
      }
      const color = solid(node);
      if (!color) return;
      if (node.w >= 200 && node.h >= 80) {
        surfaces.add(color, Math.min(node.w * node.h, 400_000));
        // A page has no corners; what is smaller and lies on one is a card.
        if (color !== background && strength(color) < 0.2) cards.add(String(cornerOf(node)));
        if (node.stroke && HEX.test(node.stroke.color ?? '') && strength(node.stroke.color) < 0.3) lines.add(node.stroke.color.toUpperCase());
      }
      if (node.h < 24 || node.h > 72 || node.w < 40 || node.w > 480 || strength(color) < 0.3) return;
      const label = labelOf(node) ?? labelOver(node, siblings);
      if (!label || contrast(label.text.color, color) < 3) return;
      accents.add(color);
      if (!radii.has(color)) radii.set(color, new Votes());
      radii.get(color)!.add(String(cornerOf(node)));
    });
  }
  const accent = accents.best();
  const radius = accent && radii.get(accent)!.best();
  const card = cards.best();
  return {
    background,
    // The same side of light and dark as the page, or its words could not be read on both.
    surface: surfaces.best((c) => c !== background && strength(c) < 0.2 && contrast(c, background) < 2),
    text: texts.best((c) => contrast(c, background) >= 7),
    accent,
    radius: radius ? Number(radius) : null,
    card_radius: card ? Number(card) : null,
    line: lines.best(),
    title_font: titleFonts.best() ?? textFonts.best(),
    text_font: textFonts.best() ?? titleFonts.best(),
  };
}

if (require.main === module) {
  const box = (w: number, h: number, color: string | null, children: Node[] = [], more: Node = {}): Node =>
    ({ type: 'board', w, h, visible: true, radius: 0, fill: color && { color, opacity: 1 }, children, ...more });
  const words = (content: string, color: string): Node => ({ type: 'text', w: 60, h: 20, visible: true, text: { content, color } });
  const button = (color: string, radius = 10) => box(120, 40, color, [box(100, 20, null, [words('Save', '#FFFFFF')])], { radius });
  const page = box(1280, 900, '#F4F6FA', [box(600, 300, '#FFFFFF', [words('A long line of plain text', '#14283F'), button('#0866D6')])]);
  assert.deepEqual(readLook([page], [page, button('#0866D6'), button('#D61F1F', 4)]), {
    background: '#F4F6FA', surface: '#FFFFFF', text: '#14283F', accent: '#0866D6', radius: 10,
    card_radius: 0, line: null, title_font: null, text_font: null,
  });
  // A box with its label beside it in the same parent, a bordered card, and two fonts.
  const at = (node: Node, x: number, y: number): Node => ({ ...node, x, y });
  const type = (node: Node, fontFamily: string, fontSize: number): Node => ({ ...node, text: { ...node.text, fontFamily, fontSize } });
  const shop = box(390, 620, '#FFF7EE', [
    at({ ...box(342, 330, '#FFFFFF'), type: 'rect', radius: 16, stroke: { color: '#EAD9C8', width: 1 } }, 24, 124),
    at(type(words('Your order', '#3A2418'), 'Newsreader', 32), 24, 32),
    at({ ...box(342, 52, '#B4532A'), type: 'rect', radius: 12 }, 24, 482),
    at(type(words('Change my order', '#FFFFFF'), 'Figtree', 17), 100, 495),
  ]);
  assert.deepEqual(readLook([shop], [shop]), {
    background: '#FFF7EE', surface: '#FFFFFF', text: '#3A2418', accent: '#B4532A', radius: 12,
    card_radius: 16, line: '#EAD9C8', title_font: 'Newsreader', text_font: 'Figtree',
  });
  // A hidden part and a cutting say nothing; a yellow label on white is no button.
  assert.equal(readLook([box(200, 60, '#FF0000')], [page]), null);
  assert.equal(readLook([page], [{ ...button('#0866D6'), visible: false }, box(120, 40, '#FFE600', [words('x', '#FFFFFF')])])!.accent, null);
  const dark = box(390, 844, '#0B0D12', [box(300, 200, '#FFFFFF'), box(300, 120, '#161A22', [words('White words', '#F5F7FA')])]);
  const night = readLook([dark], [dark])!;
  assert.deepEqual([night.background, night.surface, night.text, night.accent, night.radius], ['#0B0D12', '#161A22', '#F5F7FA', null, null]);
  if (process.argv[2]) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const rows = JSON.parse(require('node:fs').readFileSync(process.argv[2], 'utf8')) as { tree: Node }[];
    console.log(readLook([box(1280, 900, '#FFFFFF')], rows.map((row) => row.tree)));
  }
  console.log('design-look self-check ok');
}
