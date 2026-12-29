import assert from 'node:assert/strict';
import { crc32, deflateSync } from 'node:zlib';
import { Chapter, gaps, selectChapters, checkRevision } from './documentation.entity';
import { browserOptions, checkLook, formatText, printHtml, renderPdf } from './pdf-render';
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
  assert(!html.includes('Sumário') && html.includes('&lt;script&gt;'));
  assert(!html.includes('Ainda não incluídos'));
  const partialHtml = printHtml({ ...book, chapters: partial.approved, omitted: ['<b>setup'] });
  assert(partialHtml.includes('Sumário') && partialHtml.includes('Ainda não incluídos') && partialHtml.includes('<li>&lt;b&gt;setup</li>'));
  assert.equal(formatText('## Start\n\n1. Run `npm ci`.\n2. Open <b>\n\n- One\n- Two'),
    '<h3>Start</h3><ol start="1" style="counter-reset:n 0"><li><div>Run <code>npm ci</code>.</div></li><li><div>Open &lt;b&gt;</div></li></ol><ul><li><div>One</div></li><li><div>Two</div></li></ul>');
  assert.equal(formatText('Who sees what\nOnly members.\n\nA full sentence.\nNext line.'),
    '<h3>Who sees what</h3><p>Only members.</p><p>A full sentence.\nNext line.</p>');
  assert.equal(formatText('Cards\n\nBug: a problem.\n\nLast line'), '<h3>Cards</h3><p>Bug: a problem.</p><p>Last line</p>');
  const sourced = (audience: Chapter['audience']) => printHtml({ name:'Manual', color:'#445566', locale:'en',
    chapters:[{ ...chapters[0], audience, sources:['product:rule-1','api/main.ts@abc'] }] });
  assert(sourced('owner').includes('Owner guide') && !/product:rule-1|main\.ts|Sources/.test(sourced('owner')));
  assert(sourced('developer').includes('api/main.ts@abc') && !sourced('developer').includes('product:rule-1'));
  const service = new DocumentationService(null!, { assertProjectAccess: async () => { throw Error('denied'); } } as never, null!, null!);
  await assert.rejects(service.execute('owner','project','get',{editionId:'abc'} as never), /denied/);
  assert(formatText('3. Third step.').startsWith('<ol start="3" style="counter-reset:n 2">'));
  assert.equal(formatText('Bug: a problem.\n\nCard: one piece.','glossary'),
    '<dl><dt>Bug</dt><dd>A problem.</dd><dt>Card</dt><dd>One piece.</dd></dl>');
  const id = '6a4f0c1e-8f0b-4a51-9d3e-0c1b2a3d4e5f';
  let look = { cover:'#17204a', coverText:'#e8ecf4', accent:'#3d52b8', display:'Brand "x"', corners:[4.5,1.5,4.5,1.5], logo:id };
  assert.throws(() => checkLook({ ...look, coverText:'#18214b' }), /contrast/);
  for (const bad of [{ cover:'red' }, { corners:[1] }, { logo:'x' }, { css:'body{}' }, { display:'' }])
    assert.throws(() => checkLook(bad as never));
  checkLook(look = { ...look, display:'Brand' });
  const styled = printHtml({ ...book, name:'</style><b>', look, files:[{ id, font:null, data:image },
    { id:'f', font:{ family:'Brand', weight:'400', style:'normal' }, data:'data:font/woff2;base64,AAAA' }] });
  assert(styled.includes('--cover:#17204a') && styled.includes('font-family:"Brand"') && styled.includes('class="brand"><img'));
  assert(!styled.includes('</style><b>') && !html.includes('--cover:#17204a'));
  const pdf = await renderPdf(book);
  assert.equal(pdf.toString('latin1',0,5), '%PDF-');
  assert((pdf.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length > 3);
}
void check();
