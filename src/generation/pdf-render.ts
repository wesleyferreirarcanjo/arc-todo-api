import { chromium, type LaunchOptions } from 'playwright';
import type { Chapter } from './documentation.entity';
import { requireInput } from './plan';

interface Book { name: string; color: string; locale: string; chapters: Chapter[]; omitted?: string[] }
export const renderer = 'manual-v2';
const escape = (value: string) => value.replaceAll('&','&amp;').replaceAll('<','&lt;')
  .replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
const guides = {
  user: ['User guide','Guia do usuário'],
  owner: ['Owner guide','Guia do responsável'],
  developer: ['Developer guide','Guia técnico'],
};

// ponytail: only the markup chapters use (## headings, flat lists, `code`). Nested lists, bold or
// tables need a real Markdown parser. A short unpunctuated first line of a block is a heading too.
export function formatText(text: string) {
  const inline = (value: string) => escape(value).replace(/`([^`]+)`/g,'<code>$1</code>');
  const parts: { tag: string; lines: string[]; start?: string }[] = [];
  text.trim().replaceAll('\r\n','\n').split(/\n{2,}/).forEach((block, b, blocks) => {
    let open = '';
    block.split('\n').forEach((line, n, lines) => {
      const heading = /^#{1,6}\s+(.+)$/.exec(line);
      const item = /^(?:[-*]|(\d+)\.)\s+(.+)$/.exec(line);
      const title = n === 0 && (lines.length > 1 || b < blocks.length - 1) && line.length <= 60 && /[^\s.!?:;,]$/.test(line);
      const tag = heading ? 'h3' : item ? (item[1] ? 'ol' : 'ul') : title ? 'h3' : 'p';
      const value = inline(heading?.[1] ?? item?.[2] ?? line);
      if (tag === open && tag !== 'h3') parts[parts.length - 1].lines.push(value);
      else if (value.trim()) parts.push({ tag, lines: [value], start: item?.[1] });
      open = value.trim() ? tag : '';
    });
  });
  return parts.map(({ tag, lines, start }) => tag === 'ul' || tag === 'ol'
    ? `<${tag}${start ? ` start="${start}"` : ''}>${lines.map(l => `<li>${l}</li>`).join('')}</${tag}>`
    : `<${tag}>${lines.join('\n')}</${tag}>`).join('');
}

export function printHtml(book: Book) {
  const pt = book.locale.startsWith('pt');
  const guide = Object.entries(guides).filter(([key]) => book.chapters.some(c => c.audience === key))
    .map(([, names]) => names[pt ? 1 : 0]).join(' · ');
  // Product map IDs stay in Arc. Developers get the files and diagram versions they can open.
  const sources = (c: Chapter) => c.audience === 'developer' ? c.sources.filter(s => !s.startsWith('product:')) : [];
  const color = /^#[a-f\d]{6}$/i.test(book.color) ? book.color : '#444444';
  const figure = (image: string | undefined, caption: string, x?: number, y?: number) => {
    requireInput(image && /^data:image\/(png|jpeg);base64,[a-zA-Z0-9+/]+=*$/.test(image));
    const ring = x != null && y != null && Number.isFinite(x) && Number.isFinite(y)
      ? `<i style="left:${x}%;top:${y}%"></i>` : '';
    return `<figure><span><img src="${image}" alt="${escape(caption)}">${ring}</span>
      <figcaption>${escape(caption)}</figcaption></figure>`;
  };
  return `<!doctype html><html lang="${escape(book.locale)}"><head><meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
  <title>${escape(book.name)} · ${guide}</title>
  <style>
  body { font: 11pt/1.55 Arial,sans-serif; color:#1d2532; margin:0; overflow-wrap:anywhere }
  h1,h2 { line-height:1.2; border-top:4pt solid ${color}; padding-top:6mm }
  h3 { font-size:13pt; line-height:1.3; margin:6mm 0 2mm } h3+* { margin-top:0 } li { margin:1mm 0 }
  code { font:10pt/1.4 Consolas,'Liberation Mono',monospace; background:#f0f2f5; padding:0 1mm }
  h2 { break-before:page } h1,h2,h3 { break-after:avoid }
  a { color:inherit } p { white-space:pre-wrap; widows:3; orphans:3 }
  figure { margin:6mm 0; break-inside:avoid } span { position:relative; display:inline-block; max-width:100% }
  img { max-height:155mm; max-width:100%; display:block }
  i { position:absolute; width:6mm; height:6mm; border:2pt solid #b01d13; box-shadow:0 0 0 2pt white;
    border-radius:50%; transform:translate(-50%,-50%) }
  figcaption,small { font-size:10pt; color:#394456 } .verified { break-before:avoid }
  </style></head><body><h1>${escape(book.name)}</h1><p>${guide}</p><h3>${pt ? 'Sumário' : 'Contents'}</h3>
  <ol>${book.chapters.map((c,i) => `<li><a href="#c${i}">${escape(c.title)}</a></li>`).join('')}</ol>
  ${book.omitted?.length ? `<h3>${pt ? 'Ainda não incluídos' : 'Not included yet'}</h3><p>${pt
    ? 'Estes capítulos aguardam aprovação.' : 'These chapters are waiting for approval.'}</p><ul>${
    book.omitted.map(title => `<li>${escape(title)}</li>`).join('')}</ul>` : ''}
  ${book.chapters.map((c,i) => `<h2 id="c${i}">${i+1}. ${escape(c.title)}</h2>${formatText(c.text)}
  <h3>${pt ? 'Exemplo' : 'Example'}</h3>${formatText(c.example)}
  ${c.figures.map(f => figure(f.image,f.caption + (f.version ? ' · ' + f.version + ' · ' + f.labels!.join(' → ') : ''))).join('')}
  ${c.steps.map((s,j) => figure(s.image, (j+1)+'. '+s.action+' → '+s.result, s.x, s.y)).join('')}
  ${sources(c).length ? `<h3>${pt ? 'Fontes' : 'Sources'}</h3><ul>${sources(c).map(s => `<li><small>${escape(s)}</small></li>`).join('')}</ul>` : ''}
  <p class="verified"><small>${pt ? 'Verificado em' : 'Verified on'} ${escape(c.verifiedAt)}</small></p>`).join('')}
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
    return await page.pdf({ format:'A4', tagged:true, outline:true, printBackground:true,
      margin:{ top:'18mm', bottom:'22mm', left:'18mm', right:'18mm' },
      displayHeaderFooter:true, headerTemplate:'<span></span>',
      footerTemplate:`<div style="font:10pt Arial;text-align:center;width:100%">${book.locale.startsWith('pt') ? 'Página' : 'Page'}
        <span class="pageNumber"></span> / <span class="totalPages"></span></div>` });
  } finally {
    await engine.close();
  }
}
