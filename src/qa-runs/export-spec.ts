import { ConflictException } from '@nestjs/common';
import type { Candidate } from './learn';

export function exportSpec(candidate: Candidate) {
  const { path, setupRef } = candidate;
  if (!['guest', 'fresh', 'none'].includes(setupRef))
    throw new ConflictException({
      stepId: path[0].stepId,
      reason: 'Requires registered fixture setup and cleanup.',
    });
  const unsupported = path.find((p) => p.recipe.effect);
  if (unsupported)
    throw new ConflictException({
      stepId: unsupported.stepId,
      reason: 'Requires authorization for a side effect.',
    });
  return `import { test, expect } from 'playwright/test';

test.use({serviceWorkers:'block'});
test('Recorded path', async ({ page, baseURL }) => {
  const setup: {setupRef: string; cleanupRef: string} = ${JSON.stringify({ setupRef, cleanupRef: 'close-context' })};
  test.info().annotations.push({type:'setup',description:setup.setupRef},{type:'cleanup',description:setup.cleanupRef});
  expect(await page.context().cookies()).toEqual([]);
  expect(page.url()).toBe('about:blank');
  const origin = new URL(baseURL!).origin;
  let blocked = false;
  let navigation: string | undefined;
  await page.context().routeWebSocket('**/*', socket => { blocked = true; return socket.close(); });
  await page.context().route('**/*', async route => {
    const request = route.request();
    if (request.isNavigationRequest()) {
      if (request.url() !== navigation || request.frame() !== page.mainFrame()) {
        blocked = true;
        return route.abort();
      }
      navigation = undefined;
    }
    if (request.method() !== 'GET' || new URL(request.url()).origin !== origin ||
        !['document','script','stylesheet','font','image'].includes(request.resourceType())) {
      blocked = true;
      return route.abort();
    }
    const response = await route.fetch({maxRedirects:0});
    if (!response.ok()) { blocked = true; return route.abort(); }
    await route.fulfill({response});
  });
  async function check(api?: {path:string; status:number; body:string}) {
    if (!api) return;
    const response = await page.request.get(origin + api.path, {maxRedirects:0,timeout:5000});
    expect(response.status()).toBe(api.status);
    expect(await response.text()).toBe(api.body);
  }
  const steps: {stepId:string; recipe:any; forbidden:string[]; deadlineMs:number}[] = ${JSON.stringify(path,null,2)};
  for (const { stepId, recipe:a, forbidden, deadlineMs:timeout } of steps) {
    await test.step(stepId, async () => {
      await check(a.beforeCheck);
      const target = a.role ? page.getByRole(a.role,{name:a.name,exact:true}) : page.locator(a.target);
      const value = process.env[a.inputRef];
      if (a.inputRef && !value) throw Error('Missing input reference');
      if (a.action === 'navigate') {
        navigation = origin+a.path;
        await page.goto(navigation);
        expect(navigation).toBeUndefined();
      }
      if (a.action === 'click') await target.click();
      if (a.action === 'check') await target.check();
      if (a.action === 'fill') await target.fill(value!);
      if (a.action === 'select') await target.selectOption(value!);
      if (a.waitMs) await page.waitForTimeout(a.waitMs);
      const result = page.locator(a.expect.selector);
      await expect(result).toBeVisible({timeout});
      await expect(result).toBeEnabled({timeout});
      await expect(result).toHaveText(a.expect.text,{timeout,useInnerText:true});
      await expect(result).toBeInViewport({ratio:1,timeout});
      expect(await result.evaluate(n=>{
        const bounds = n.getBoundingClientRect();
        for (let parent:Element|null=n;parent;parent=parent.parentElement) {
          const style = getComputedStyle(parent);
          const box = parent.getBoundingClientRect();
          if (Number(style.opacity) === 0 || style.visibility !== 'visible' ||
              (style.overflowX !== 'visible' && (n.scrollWidth>n.clientWidth || box.left>bounds.left || box.right<bounds.right)) ||
              (style.overflowY !== 'visible' && (n.scrollHeight>n.clientHeight || box.top>bounds.top || box.bottom<bounds.bottom))) return false;
        }
        const range=document.createRange();
        range.selectNodeContents(n);
        return Array.from(range.getClientRects()).every(box=>[0.1,0.5,0.9].every(x=>
          n.contains(document.elementFromPoint(box.x+box.width*x,box.y+box.height/2))));
      })).toBe(true);
      await check(a.check);
      for (const text of forbidden) await expect(page.getByText(text,{exact:true}).filter({visible:true})).toHaveCount(0,{timeout:1});
      expect(blocked).toBe(false);
    });
  }
});\n`;
}
