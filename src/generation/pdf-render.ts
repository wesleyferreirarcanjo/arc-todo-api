import { BadRequestException } from '@nestjs/common';
import { isUUID } from 'class-validator';
import { chromium, type LaunchOptions } from 'playwright';
import type { Chapter } from './documentation.entity';
import type { DesignFontFace } from '../design/design-paint.util';
import { only, requireInput } from './plan';

const colors = ['cover','coverText','text','muted','line','accent','note'] as const;
/** How one product looks. Fonts are families and pictures are files from the project's own Design. */
export interface Look extends Partial<Record<typeof colors[number], string>> {
  display?: string;
  body?: string;
  /** Millimetres: top left, top right, bottom right, bottom left. */
  corners?: number[];
  logo?: string;
  shot?: string;
}
interface File { id: string; font: DesignFontFace | null; data: string }
interface Book { name: string; color: string; locale: string; chapters: Chapter[]; omitted?: string[]; look?: Look | null; files?: File[] }
export const renderer = 'manual-v3';
const escape = (value: string) => value.replaceAll('&','&amp;').replaceAll('<','&lt;')
  .replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
const css = (value: string) => `"${value.replace(/[^\p{L}\p{N} ]/gu, c => `\\${c.codePointAt(0)!.toString(16)} `)}"`;
const guides = {
  user: ['User guide','Guia do usuário'],
  owner: ['Owner guide','Guia do responsável'],
  developer: ['Developer guide','Guia técnico'],
};

const contrast = (a: string, b: string) => {
  const [x, y] = [a, b].map(hex => [1,3,5].map(i => parseInt(hex.slice(i,i+2),16) / 255)
    .map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
    .reduce((sum, v, i) => sum + v * [.2126,.7152,.0722][i], 0)).sort((m, n) => n - m);
  return (x + .05) / (y + .05);
};
export function checkLook(look: Look) {
  only(look, [...colors,'display','body','corners','logo','shot']);
  requireInput(colors.every(c => look[c] === undefined || /^#[a-f\d]{6}$/i.test(String(look[c]))) &&
    [look.display,look.body].every(f => f === undefined || (typeof f === 'string' && f.trim() && f.length <= 100)) &&
    [look.logo,look.shot].every(id => id === undefined || isUUID(id)) &&
    (look.corners === undefined || (Array.isArray(look.corners) && look.corners.length === 4 &&
      look.corners.every(n => typeof n === 'number' && n >= 0 && n <= 12))));
  const { cover = '#ffffff', coverText = '#1d2532', text = '#1d2532', muted = '#4b566a', accent = '#33415c', note = '#f0f2f5' } = look;
  const pairs = [[coverText,cover],[text,'#ffffff'],[text,note],[muted,'#ffffff'],[accent,'#ffffff'],[accent,note]];
  if (pairs.some(([a, b]) => contrast(a,b) < 4.5)) throw new BadRequestException('Text colors need a contrast of at least 4.5 with their background.');
}

// ponytail: only the markup chapters use (## headings, flat lists, `code`). Nested lists, bold or
// tables need a real Markdown parser. A short unpunctuated first line of a block is a heading too.
export function formatText(text: string, topic = '') {
  const inline = (value: string) => escape(value).replace(/`([^`]+)`/g,'<code>$1</code>');
  const parts: { tag: string; lines: string[]; start?: string }[] = [];
  text.trim().replaceAll('\r\n','\n').split(/\n{2,}/).forEach((block, b, blocks) => {
    let open = '';
    block.split('\n').forEach((line, n, lines) => {
      const heading = /^#{1,6}\s+(.+)$/.exec(line);
      const item = /^(?:[-*]|(\d+)\.)\s+(.+)$/.exec(line);
      const title = n === 0 && (lines.length > 1 || b < blocks.length - 1) && line.length <= 60 && /[^\s.!?:;,]$/.test(line);
      const term = topic === 'glossary' ? /^([^.:]{2,40}): (.+)$/.exec(line) : null;
      const action = topic === 'getting-started' && item?.[1] ? /^([^.!?]{2,40})\. (.+)$/.exec(item[2]) : null;
      const tag = heading ? 'h3' : item ? (item[1] ? 'ol' : 'ul') : term ? 'dl' : title ? 'h3' : 'p';
      const value = term ? `<dt>${inline(term[1])}</dt><dd>${inline(term[2][0].toUpperCase() + term[2].slice(1))}</dd>`
        : action ? `<b>${inline(action[1])}</b>${inline(action[2])}` : inline(heading?.[1] ?? item?.[2] ?? line);
      const last = parts[parts.length - 1];
      if ((tag === open || (tag === 'dl' && last?.tag === tag)) && tag !== 'h3') last.lines.push(value);
      else if (value.trim()) parts.push({ tag, lines: [value], start: item?.[1] });
      open = value.trim() ? tag : '';
    });
  });
  return parts.map(({ tag, lines, start }) => tag === 'ul' || tag === 'ol'
    ? `<${tag}${start ? ` start="${start}" style="counter-reset:n ${+start - 1}"` : ''}>${lines.map(l => `<li><div>${l}</div></li>`).join('')}</${tag}>`
    : `<${tag}>${lines.join(tag === 'dl' ? '' : '\n')}</${tag}>`).join('');
}

/** The opening sentences answer the chapter's question, so they are set larger. */
function chapterText({ text, topic }: Chapter) {
  const [first, ...rest] = text.trim().replaceAll('\r\n','\n').split('\n');
  if (/^(#|[-*] |\d+\. )/.test(first) || !/[.!?]$/.test(first)) return formatText(text, topic);
  const sentences = first.split(/(?<=[.!?])\s+/);
  let n = 1;
  while (n < sentences.length && sentences.slice(0,n + 1).join(' ').length < 190) n++;
  const more = [sentences.slice(n).join(' '), ...rest].join('\n').trim();
  return formatText(sentences.slice(0,n).join(' ')).replace('<p>','<p class="lead">') + (more && formatText(more, topic));
}

export function printHtml(book: Book) {
  const pt = book.locale.startsWith('pt');
  const guide = Object.entries(guides).filter(([key]) => book.chapters.some(c => c.audience === key))
    .map(([, names]) => names[pt ? 1 : 0]).join(' · ');
  // Product map IDs stay in Arc. Developers get the files and diagram versions they can open.
  const sources = (c: Chapter) => c.audience === 'developer'
    ? c.sources.filter(s => !s.startsWith('product:')).map(s => s.replace(/@([a-f\d]{7})[a-f\d]{33}$/,'@$1')) : [];
  const color = /^#[a-f\d]{6}$/i.test(book.color) ? book.color : '#444444';
  const look = book.look ?? {}, files = book.files ?? [];
  const picture = (id?: string) => files.find(f => f.id === id && !f.font)?.data;
  const image = (data: string | undefined, alt: string) => {
    requireInput(data && /^data:image\/(png|jpeg|webp|gif);base64,[a-zA-Z0-9+/]+=*$/.test(data));
    return `<img src="${data}" alt="${escape(alt)}">`;
  };
  const figure = (data: string | undefined, caption: string, x?: number, y?: number) => {
    const ring = x != null && y != null && Number.isFinite(x) && Number.isFinite(y)
      ? `<i style="left:${x}%;top:${y}%"></i>` : '';
    return `<figure><span>${image(data,caption)}${ring}</span><figcaption>${escape(caption)}</figcaption></figure>`;
  };
  const fonts = files.filter(f => f.font).map(({ font, data }) => {
    requireInput(/^data:[\w./+-]+;base64,[a-zA-Z0-9+/]+=*$/.test(data));
    return `@font-face{font-family:${css(font!.family)};src:url(${data});font-weight:${font!.weight};font-style:${font!.style}${
      font!.unicode_range ? ';unicode-range:' + font!.unicode_range : ''}}`;
  }).join('');
  const family = (name?: string) => (name ? css(name) + ',' : '') + "Arial,'Liberation Sans',FreeSans,sans-serif";
  const [tl, tr, br, bl] = look.corners ?? [2,2,2,2];
  const checked = book.chapters.map(c => c.verifiedAt).sort().at(-1)!;
  const date = new Intl.DateTimeFormat(book.locale,{ dateStyle:'long',timeZone:'UTC' }).format(new Date(checked));
  const logo = picture(look.logo), shot = picture(look.shot);
  return `<!doctype html><html lang="${escape(book.locale)}"><head><meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'">
  <title>${escape(book.name)} · ${guide}</title>
  <style>${fonts}
  :root { --cover:${look.cover ?? `color-mix(in srgb,${color} 12%,white)`}; --cover-text:${look.coverText ?? '#1d2532'};
    --text:${look.text ?? '#1d2532'}; --muted:${look.muted ?? '#4b566a'}; --line:${look.line ?? '#d9dee7'};
    --accent:${look.accent ?? `color-mix(in srgb,${color} 45%,black)`}; --note:${look.note ?? `color-mix(in srgb,${color} 10%,white)`};
    --corners:${tl}mm ${tr}mm ${br}mm ${bl}mm; --small:${tl / 3}mm ${tr / 3}mm ${br / 3}mm ${bl / 3}mm;
    --display:${family(look.display ?? look.body)}; --body:${family(look.body)} }
  @page { size:A4; margin:24mm 20mm; @bottom-left { content:${css(`${book.name} · ${guide}`)}; font:9pt var(--body); color:var(--muted) }
    @bottom-right { content:counter(page); font:9pt var(--body); color:var(--muted) } }
  @page cover { margin:0; @bottom-left { content:none } @bottom-right { content:none } }
  * { box-sizing:border-box } html { print-color-adjust:exact }
  body { font:10.3pt/1.5 var(--body); color:var(--text); margin:0; overflow-wrap:anywhere; font-variant-numeric:tabular-nums }
  h1,h2,h3 { font-family:var(--display); font-weight:${look.display ? 500 : 700}; break-after:avoid; text-wrap:balance }
  .cover { page:cover; height:297mm; padding:20mm; display:flex; flex-direction:column; overflow:hidden; break-after:page;
    background:var(--cover); color:var(--cover-text) }
  .brand { display:flex; align-items:center; gap:4mm; font:500 17pt/1.2 var(--display) } .brand img { height:12mm }
  h1 { font-size:46pt; line-height:1.05; margin:26mm 0 0 }
  .shot { margin:14mm -34mm 0 0; height:104mm; border-radius:var(--corners); overflow:hidden }
  .shot img { width:100%; height:100%; object-fit:cover; object-position:left top }
  .cover p { margin:auto 0 0 }
  h2 { font-size:25pt; line-height:1.12; margin:0 0 5mm; break-before:page } .cover+h2 { break-before:auto }
  h3 { font-size:14.5pt; line-height:1.25; margin:6mm 0 2mm }
  p { white-space:pre-wrap; margin:0 0 3.2mm; max-width:155mm; widows:3; orphans:3 }
  .lead { font-size:13pt; color:var(--muted); margin-bottom:6mm }
  a { color:inherit; text-decoration:none } img { display:block; max-width:100% }
  code { font:.9em Consolas,'Liberation Mono',FreeMono,monospace; background:var(--note); padding:.1em .35em; border-radius:3px }
  ul,ol { list-style:none; padding:0; margin:3mm 0 4mm } ul { max-width:160mm } li,dt,dd { break-inside:avoid }
  ul li { position:relative; padding-left:6mm; margin-bottom:2mm }
  ul li::before { content:""; position:absolute; left:1mm; top:.6em; width:1.8mm; height:1.8mm; background:var(--accent); border-radius:var(--small) }
  ol { counter-reset:n } ol li { counter-increment:n; display:grid; grid-template-columns:8mm 1fr; gap:5mm; padding:2.6mm 0; border-top:1px solid var(--line) }
  ol li::before { content:counter(n); height:8mm; display:grid; place-items:center; font-weight:700;
    color:var(--accent); background:var(--note); border-radius:var(--small) }
  li b { display:block }
  .toc li { font-size:13pt; padding:4mm 0; align-items:center }
  dl { display:grid; grid-template-columns:42mm 1fr; margin:4mm 0 } dt,dd { padding:3mm 0; margin:0; border-top:1px solid var(--line) }
  dt { font-weight:700; padding-right:5mm } dd { color:var(--muted) }
  figure { margin:5mm 0; break-inside:avoid } figure span { position:relative; display:inline-block; max-width:100% }
  figure span img { max-height:150mm; border-radius:var(--corners) }
  figure i { position:absolute; width:6mm; height:6mm; border:2pt solid #b01d13; box-shadow:0 0 0 2pt white;
    border-radius:50%; transform:translate(-50%,-50%) }
  figcaption { font-size:9pt; color:var(--muted); margin-top:2mm }
  .note { background:var(--note); border-radius:var(--corners); padding:4mm 6mm; margin:5mm 0; break-inside:avoid }
  .note h3 { font:700 10.3pt/1.5 var(--body); margin:0 0 1mm } .note p { margin:0; max-width:none }
  .sources { break-before:avoid; break-inside:avoid; font-size:8.5pt; line-height:1.5; color:var(--muted); margin-top:5mm }
  .sources h3 { font-size:11pt; margin:0 0 1mm } .sources p { margin:0; max-width:none }
  </style></head><body><section class="cover"><div class="brand">${logo ? image(logo,'') : ''}${escape(book.name)}</div>
  <h1>${guide}</h1>${shot ? `<div class="shot">${image(shot,'')}</div>` : ''}<p>${date}</p></section>
  ${book.chapters.length > 3 || book.omitted?.length ? `<h2>${pt ? 'Sumário' : 'Contents'}</h2>
  <ol class="toc">${book.chapters.map((c,i) => `<li><a href="#c${i}">${escape(c.title)}</a></li>`).join('')}</ol>` : ''}
  ${book.omitted?.length ? `<h3>${pt ? 'Ainda não incluídos' : 'Not included yet'}</h3><p>${pt
    ? 'Estes capítulos aguardam aprovação.' : 'These chapters are waiting for approval.'}</p><ul>${
    book.omitted.map(title => `<li>${escape(title)}</li>`).join('')}</ul>` : ''}
  ${book.chapters.map((c,i) => `<h2 id="c${i}">${escape(c.title)}</h2>${chapterText(c)}
  ${c.figures.map(f => figure(f.image,f.caption + (f.version ? ' · ' + f.version + ' · ' + f.labels!.join(' → ') : ''))).join('')}
  ${c.steps.map((s,j) => figure(s.image, (j+1)+'. '+s.action+' → '+s.result, s.x, s.y)).join('')}
  <div class="note"><h3>${pt ? 'Exemplo' : 'Example'}</h3>${formatText(c.example)}</div>
  <div class="sources">${sources(c).length ? `<h3>${pt ? 'Fontes' : 'Sources'}</h3>${sources(c).map(s => `<p>${escape(s)}</p>`).join('')}` : ''}
  <p>${pt ? 'Verificado em' : 'Verified on'} ${escape(c.verifiedAt)}</p></div>`).join('')}
  </body></html>`;
}

export function browserOptions(executablePath = process.env.CHROME_PATH): LaunchOptions {
  // The unprivileged Alpine runner uses the same system Chromium as Design.
  // Keep the Chromium sandbox on for local browsers and all other environments.
  const container = process.platform === 'linux' && process.getuid?.() === 1000 &&
    process.env.ARC_PDF_CONTAINER === '1' && executablePath === '/usr/bin/chromium-browser';
  return {
    chromiumSandbox: !container,
    ...(executablePath ? { executablePath } : process.platform === 'win32' ? { channel: 'msedge' } : {}),
    env: { HOME: process.env.HOME ?? '', PATH: process.env.PATH ?? '',
      ...(process.platform === 'win32' && { SystemRoot: process.env.SystemRoot! }) },
  };
}

export async function renderPdf(book: Book) {
  const html = printHtml(book);
  const engine = await chromium.launch(browserOptions());
  try {
    const context = await engine.newContext({ javaScriptEnabled: false, serviceWorkers:'block',
      acceptDownloads:false, offline:true, locale:book.locale });
    await context.route('**/*', route => route.abort());
    const page = await context.newPage();
    await page.setContent(html, { waitUntil:'load', timeout:15000 });
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all(Array.from(document.images, image => image.decode()));
    });
    return await page.pdf({ preferCSSPageSize:true, tagged:true, outline:true, printBackground:true });
  } finally {
    await engine.close();
  }
}
