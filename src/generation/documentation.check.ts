import assert from 'node:assert/strict';
import { crc32, deflateSync } from 'node:zlib';
import { Chapter, gaps, selectChapters, checkRevision } from './documentation.entity';
import { browserOptions, formatText, printHtml, renderPdf } from './pdf-render';
import { DocumentationService } from './documentation.service';

async function check() {
  assert.equal(browserOptions('/usr/bin/chromium-browser').executablePath, '/usr/bin/chromium-browser');
  assert.equal(browserOptions('').chromiumSandbox, true);
  const chapters: Chapter[] = ['intro','setup','architecture'].map((topic, i) => ({
    id: topic, topic, audience: i === 2 ? 'developer' : 'user', locale: 'pt-BR',
    title: topic, text: '<script>alert(1)</script>\nInício da operação. '.repeat(160),
    example: 'Exemplo', sourceRefs: ['product:' + topic], assetRefs: i === 2 ? ['asset:private'] : [],
    hashes: { ['product:' + topic]: '1' }, verifiedAt: '2026-01-02', status: 'approved',
    figures: [], steps: [], sources: [topic],
  }));
  chapters[2].figures.push({ref:'asset:private', caption:'private',version:'123',labels:['service','storage']});
  const current = new Map(chapters.map(c => [c.sourceRefs[0], '1']));
  current.set('asset:private', '1');
  chapters[2].hashes['asset:private'] = '1';
  current.set('product:setup', '2');
  assert.deepEqual(chapters.filter(c => gaps(c, current).length).map(c => c.topic), ['setup']);
  assert.throws(() => checkRevision(2,1), /revision/);
  const { approved: selected, omitted } = selectChapters(chapters, ['user'], 'pt-BR');
  assert.deepEqual(selected.map(c => c.topic), ['intro','setup']);
  assert.deepEqual(omitted, []);
  const pending = chapters.map(c => ({ ...c, status: c.topic === 'intro' ? c.status : 'draft' as const }));
  const partial = selectChapters(pending, ['user'], 'pt-BR');
  assert.deepEqual([partial.approved.map(c => c.topic), partial.omitted], [['intro'], ['setup']]);
  assert.throws(() => selectChapters(pending, ['user','developer'], 'pt-BR'));
  const chunk = (key: string, data: Buffer) => {
    const len = Buffer.alloc(4), crc = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const bytes = Buffer.concat([Buffer.from(key),data]);
    crc.writeUInt32BE(crc32(bytes));
    return Buffer.concat([len,bytes,crc]);
  };
  const image = 'data:image/png;base64,' + Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),
    chunk('IHDR',Buffer.from('00000080000008000800000000','hex')),
    chunk('IDAT',deflateSync(Buffer.alloc(2048*129))),chunk('IEND',Buffer.alloc(0))]).toString('base64');
  selected[0].steps.push({captureRef:'source:step', action:'Abrir',result:'Página aberta',image,x:50,y:30});
  const book = { name: 'Manual', color: '#445566', chapters: selected, locale: 'pt-BR' };
  const html = printHtml(book);
  assert(!html.includes('private') && !html.includes('architecture') && !html.includes('<script>'));
  assert(html.includes('Sumário') && html.includes('&lt;script&gt;'));
  assert(!html.includes('Ainda não incluídos'));
  const partialHtml = printHtml({ ...book, chapters: partial.approved, omitted: ['<b>setup'] });
  assert(partialHtml.includes('Ainda não incluídos') && partialHtml.includes('<li>&lt;b&gt;setup</li>'));
  assert.equal(formatText('## Start\n\n1. Run `npm ci`.\n2. Open <b>\n\n- One\n- Two'),
    '<h3>Start</h3><ol start="1"><li>Run <code>npm ci</code>.</li><li>Open &lt;b&gt;</li></ol><ul><li>One</li><li>Two</li></ul>');
  assert.equal(formatText('Who sees what\nOnly members.\n\nA full sentence.\nNext line.'),
    '<h3>Who sees what</h3><p>Only members.</p><p>A full sentence.\nNext line.</p>');
  assert.equal(formatText('Cards\n\nBug: a problem.\n\nLast line'), '<h3>Cards</h3><p>Bug: a problem.</p><p>Last line</p>');
  const sourced = (audience: Chapter['audience']) => printHtml({ name:'Manual', color:'#445566', locale:'en',
    chapters:[{ ...chapters[0], audience, sources:['product:rule-1','api/main.ts@abc'] }] });
  assert(sourced('owner').includes('Owner guide') && !/product:rule-1|main\.ts|Sources/.test(sourced('owner')));
  assert(sourced('developer').includes('api/main.ts@abc') && !sourced('developer').includes('product:rule-1'));
  const service = new DocumentationService(null!, { assertProjectAccess: async () => { throw Error('denied'); } } as never, null!, null!);
  await assert.rejects(service.execute('owner','project','get',{editionId:'abc'} as never), /denied/);
  const pdf = await renderPdf(book);
  assert.equal(pdf.toString('latin1',0,5), '%PDF-');
  assert((pdf.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length > 3);
}
void check();
