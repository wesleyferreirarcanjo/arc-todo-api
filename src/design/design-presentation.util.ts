import assert from 'node:assert/strict';

/** Landscape A4 at 96 dpi minus page margins and the caption strip (#arc-1068). */
export const PDF_CONTENT_W = 1043;
export const PDF_CONTENT_H = 620;
/** A board that fits one page by shrinking at most this much more than its width allows stays on one page. */
const ONE_PAGE_MIN_RATIO = 0.75;

export interface PresentationSlide {
  page_id: string;
  board_id: string;
  caption: string;
}

export interface BuiltSlide {
  n: number;
  w: number;
  h: number;
  caption: string;
  page_id: string;
  board_id: string;
  source_page_version: number;
}

export function presentationPrefix(designId: string, id: string): string {
  return `designs/${designId}/presentations/${id}`;
}

/** Object keys of a built deck: the PDF plus one PNG per slide. */
export function presentationKeys(designId: string, id: string, slideCount: number): string[] {
  const prefix = presentationPrefix(designId, id);
  return [`${prefix}/deck.pdf`, ...Array.from({ length: slideCount }, (_, i) => `${prefix}/slide-${i + 1}.png`)];
}

/** The widest top-level board on a page, the default slide pick; null when the page has none. */
export function defaultBoardId(boards: { id: string; w: number }[]): string | null {
  let best: { id: string; w: number } | null = null;
  for (const b of boards) if (!best || b.w > best.w) best = b;
  return best?.id ?? null;
}

/**
 * How one board lays out on PDF pages: one scale for every slice and the source-px
 * rows each page shows. Tall boards keep their width scale and continue over pages.
 */
export function pdfPagesFor(board: { w: number; h: number }): {
  scale: number;
  slices: { y: number; h: number }[];
} {
  const widthScale = Math.min(1, PDF_CONTENT_W / board.w);
  const fitScale = Math.min(widthScale, PDF_CONTENT_H / board.h);
  // ponytail: fixed 0.75 shrink threshold decides "fits one page"; tune if decks read too small.
  if (fitScale >= widthScale * ONE_PAGE_MIN_RATIO) {
    return { scale: fitScale, slices: [{ y: 0, h: board.h }] };
  }
  const step = PDF_CONTENT_H / widthScale;
  const slices: { y: number; h: number }[] = [];
  for (let y = 0; y < board.h; y += step) slices.push({ y, h: Math.min(step, board.h - y) });
  return { scale: widthScale, slices };
}

/** True when the deck no longer matches what was built: never built, slides changed, or a page moved on. */
export function isStale(
  slides: PresentationSlide[],
  built: BuiltSlide[] | null,
  pageVersions: Map<string, number>,
): boolean {
  if (!built) return true;
  if (slides.length !== built.length) return true;
  return slides.some((s, i) => {
    const b = built[i];
    return (
      s.page_id !== b.page_id ||
      s.board_id !== b.board_id ||
      s.caption !== b.caption ||
      pageVersions.get(b.page_id) !== b.source_page_version
    );
  });
}

export const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** "D MMM YYYY", e.g. 18 Dec 2026, in UTC so the cover date does not depend on the server zone. */
export function coverDate(d: Date): string {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${d.getUTCDate()} ${months[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** Print HTML for the deck: a cover, then each board's slices with its caption. Images are data URIs. */
export function deckHtml(
  title: string,
  date: Date,
  slides: { w: number; h: number; caption: string; png: Buffer }[],
): string {
  const pages = slides.flatMap((s) => {
    const { scale, slices } = pdfPagesFor(s);
    const src = `data:image/png;base64,${s.png.toString('base64')}`;
    const width = s.w * scale;
    return slices.map(
      (cut) =>
        `<section class="slide"><div class="cut" style="width:${width}px;height:${cut.h * scale}px">` +
        `<img src="${src}" style="width:${width}px;margin-top:${-cut.y * scale}px" alt=""></div>` +
        (s.caption ? `<p>${escapeHtml(s.caption)}</p>` : '') +
        `</section>`,
    );
  });
  return `<!doctype html><html><head><meta charset="utf-8"><style>
@page { size: A4 landscape; margin: 10mm 10mm 12mm; }
* { box-sizing: border-box; }
body { margin: 0; font-family: system-ui, -apple-system, 'Segoe UI', sans-serif; color: #1a1a1a; }
section { height: 186mm; page-break-after: always; break-after: page; display: flex; flex-direction: column; align-items: center; }
section:last-child { page-break-after: auto; break-after: auto; }
.cover { justify-content: center; }
.cover h1 { font-size: 32pt; margin: 0 0 8pt; text-align: center; }
.cover time { font-size: 14pt; color: #555; }
.cut { overflow: hidden; flex: none; }
.cut img { display: block; }
p { margin: 10pt 0 0; font-size: 12pt; max-width: ${PDF_CONTENT_W}px; text-align: center; }
</style></head><body>
<section class="cover"><h1>${escapeHtml(title)}</h1><time>${coverDate(date)}</time></section>
${pages.join('\n')}
</body></html>`;
}

if (require.main === module) {
  assert.equal(defaultBoardId([{ id: 'a', w: 375 }, { id: 'b', w: 1440 }]), 'b');
  assert.equal(defaultBoardId([]), null);

  const wide = pdfPagesFor({ w: 1440, h: 900 });
  assert.equal(wide.slices.length, 1);
  assert.ok(wide.scale * 900 <= PDF_CONTENT_H + 1e-9 && wide.scale * 1440 <= PDF_CONTENT_W + 1e-9);

  const tall = pdfPagesFor({ w: 375, h: 4000 });
  assert.ok(tall.slices.length > 1);
  assert.equal(tall.scale, 1);
  assert.equal(tall.slices.reduce((a, s) => a + s.h, 0), 4000);
  assert.ok(tall.slices.every((s) => s.h * tall.scale <= PDF_CONTENT_H + 1e-9));

  const html = deckHtml('Deck <i>', new Date('2026-12-18T12:00:00Z'), [
    { w: 100, h: 100, caption: '<b>x</b>', png: Buffer.from('png') },
  ]);
  assert.ok(html.includes('&#60;b&#62;x&#60;/b&#62;') && !html.includes('<b>x</b>'));
  assert.ok(html.includes('Deck &#60;i&#62;') && html.includes('18 Dec 2026'));

  const slides = [{ page_id: 'p', board_id: 'b', caption: '' }];
  const built = [{ n: 1, w: 1, h: 1, caption: '', page_id: 'p', board_id: 'b', source_page_version: 2 }];
  assert.equal(isStale(slides, null, new Map()), true);
  assert.equal(isStale(slides, built, new Map([['p', 2]])), false);
  assert.equal(isStale(slides, built, new Map([['p', 3]])), true);
  assert.equal(isStale([{ ...slides[0], caption: 'x' }], built, new Map([['p', 2]])), true);
  console.log('design-presentation.util checks passed');
}
