import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright';
import { inspectAuditPage } from '../qa-worker/layout-check';
import { measure, renderEvidence, routeStatus, verifyImage } from './audit-measurements';

async function check() {
  const browser = await chromium.launch(process.platform === 'win32' && !existsSync(chromium.executablePath())
    ? { channel: 'msedge' } : {});
  try {
    for (const width of [375, 1366]) {
      const page = await browser.newPage({ viewport: { width, height: 700 }, locale: 'en-US' });
      await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body:
        '<style>button{width:24px;overflow:hidden;white-space:nowrap;color:red}</style>' +
        '<main><button data-component="save">Clipped control</button><time>2026-12-29</time>' +
        '<dialog open><h1 style="font-size:6px">Hierarchy</h1></dialog><iframe></iframe></main>' }));
      await page.goto('https://example.test/outside');
      const approval = { origin: 'https://example.test', path: '/outside', mask: [], persona: 'editor' };
      assert.equal(routeStatus('/denied', [approval], false), 'blocked');
      assert.equal(routeStatus('/outside', [approval], false), 'unvisited');
      await assert.rejects(inspectAuditPage(page, { ...approval, path: '/other' }, 'editor'));
      const { png, probe } = await inspectAuditPage(page, approval, 'editor');
      assert.ok(probe.gaps.includes('unsupported-frame'));
      const rules = [{ elementKey: 'save', property: 'color' as const, expected: 'rgb(0, 0, 255)', rule: 'primary' }];
      const flags = measure(probe, rules);
      assert.deepEqual(flags.map(f => f.category).sort(), ['clipped', 'color']);
      assert.ok(probe.elements.some(e => e.role === 'h1'));
      const image = verifyImage(png, width, 700);
      assert.throws(() => verifyImage(png, width + 1, 700));
      const { overview, crop } = renderEvidence(image, flags[0].bounds);
      assert.ok(!overview.equals(png) && crop.readUInt32BE(16) < width);
      await page.locator('time').evaluate(el => el.textContent = '2026-12-30');
      assert.deepEqual(measure((await inspectAuditPage(page, approval, 'editor')).probe, rules), flags);
      await page.locator('main').evaluate(el => el.setAttribute('aria-busy', 'true'));
      await assert.rejects(inspectAuditPage(page, approval, 'editor'), /unstable/);
      await page.close();
    }
  } finally { await browser.close(); }
}
void check();
