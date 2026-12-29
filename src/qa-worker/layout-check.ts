import type { Page } from 'playwright';
import type { Viewport } from './viewports';

export type LayoutRules = {
  scroll?: string[];
  overlays?: string[];
  required?: { selector: string; maxLines?: number }[];
};
export type Discrepancy = {
  kind: 'overflow' | 'clipped' | 'obstructed' | 'keyboard' | 'visibility' | 'wrapping';
  target: string;
  expected: number;
  actual: number;
};
export type Measurement = { browserVersion: string; findings: Discrepancy[] };

export async function measureLayout(
  page: Page,
  pin: Viewport,
  rules: LayoutRules = {},
  timeout: number,
): Promise<Measurement> {
  if (timeout <= 0) throw Error('expired');
  const browserVersion = page.context().browser()!.version();
  const findings = await page.evaluate(
    async ({ pin, rules, timeout }) => {
      const deadline = performance.now() + timeout;
      const tick = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const selector = 'button,a[href],input,select,textarea,[role=button],[role=link],[tabindex]';
      const root = document.documentElement;
      const controls = () => Array.from(document.querySelectorAll<HTMLElement>(selector));
      let previous = '';
      for (;;) {
        if (performance.now() >= deadline) throw Error('unstable');
        await tick();
        if (
          document.fonts.status !== 'loaded' ||
          Array.from(document.images).some((i) => i.src && (!i.complete || !i.naturalWidth))
        ) {
          previous = '';
          continue;
        }
        const signature = JSON.stringify([
          root.scrollWidth,
          root.scrollHeight,
          ...controls().map((node) => node.getBoundingClientRect()),
        ]);
        if (previous === signature) break;
        previous = signature;
      }
      if (
        innerWidth !== pin.width ||
        innerHeight !== pin.height ||
        Math.abs(devicePixelRatio - pin.deviceScaleFactor) > 0.001 ||
        navigator.language !== pin.locale ||
        visualViewport?.scale !== pin.zoom
      )
        throw Error('viewport');
      const findings: Discrepancy[] = [];
      const visible = (el: Element) =>
        el.checkVisibility({
          opacityProperty: true,
          visibilityProperty: true,
        }) &&
        el.getBoundingClientRect().width > 0 &&
        el.getBoundingClientRect().height > 0;
      const excluded = (node: Element, list?: string[]) => list?.some((s) => node.closest(s));
      if (root.scrollWidth > root.clientWidth)
        findings.push({
          kind: 'overflow',
          target: 'document',
          expected: root.clientWidth,
          actual: root.scrollWidth,
        });
      rules.required?.forEach(({ selector, maxLines }, index) => {
        const target = 'required-' + index;
        const el = Array.from(document.querySelectorAll(selector)).find(visible);
        if (!el) findings.push({ kind: 'visibility', target, expected: 1, actual: 0 });
        else if (maxLines) {
          const range = document.createRange();
          range.selectNodeContents(el);
          const lines = new Set(Array.from(range.getClientRects(), (r) => Math.round(r.top))).size;
          if (lines > maxLines)
            findings.push({
              kind: 'wrapping',
              target,
              expected: maxLines,
              actual: lines,
            });
        }
      });
      controls().forEach((el, index) => {
        if (
          !visible(el) ||
          el.matches(':disabled,[aria-disabled=true]') ||
          excluded(el, rules.overlays)
        )
          return;
        const target = 'control-' + index;
        if (
          (el.tabIndex < 0 || el.closest('[inert]')) &&
          el.matches('button,a[href],input,select,textarea,[role=button],[role=link]') &&
          !el.closest('[role=toolbar],[role=menu],[role=tablist],[role=grid]')
        )
          findings.push({
            kind: 'keyboard',
            target,
            expected: 0,
            actual: el.closest('[inert]') ? -1 : el.tabIndex,
          });
        const rect = el.getBoundingClientRect();
        const x = rect.left + rect.width / 2,
          y = rect.top + rect.height / 2;
        for (let node: HTMLElement | null = el; node; node = node.parentElement) {
          const style = getComputedStyle(node);
          const bounds = node.getBoundingClientRect();
          if (
            rules.scroll?.some((s) => node!.matches(s)) &&
            (x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom)
          )
            return;
          for (const horizontal of [true, false]) {
            const overflow = horizontal ? style.overflowX : style.overflowY;
            if (!['clip', 'hidden'].includes(overflow)) continue;
            const expected = horizontal ? node.clientWidth : node.clientHeight;
            const actual =
              node === el
                ? horizontal
                  ? el.scrollWidth
                  : el.scrollHeight
                : expected +
                  Math.ceil(
                    horizontal
                      ? Math.max(bounds.left - rect.left, rect.right - bounds.right)
                      : Math.max(bounds.top - rect.top, rect.bottom - bounds.bottom),
                  );
            if (actual > expected) {
              findings.push({ kind: 'clipped', target, expected, actual });
              return;
            }
          }
        }
        if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return;
        const hit = document.elementFromPoint(x, y);
        if (!el.contains(hit) && !(hit && excluded(hit, rules.overlays)))
          findings.push({ kind: 'obstructed', target, expected: 1, actual: 0 });
      });
      if (findings.length > 128 || performance.now() > deadline) throw Error('incomplete');
      return findings;
    },
    { pin, rules, timeout },
  );
  return { browserVersion, findings };
}

/** Explicit local capture of an already-open approved test page. Never navigate or interact. */
export async function inspectAuditPage(page: Page, approval: {
  origin: string; path: string; persona: string; mask: string[];
}, persona: string, rules: LayoutRules = {}) {
  const href = approval.origin + approval.path;
  if (persona !== approval.persona || !persona || new URL(href).origin !== approval.origin ||
      page.url() !== href || !Array.isArray(approval.mask)) throw Error('denied');
  const pin = await page.evaluate(() => ({
    width: innerWidth, height: innerHeight, locale: navigator.language, deviceScaleFactor: devicePixelRatio,
  }));
  const layout = await measureLayout(page, { ...pin, setupRef: 'audit', zoom: 1, browser: 'chromium' }, rules, 3000);
  const masks = ['input,textarea,select,[contenteditable],iframe,canvas,video,[data-sensitive],[data-private],[data-dynamic],[autocomplete]', ...approval.mask];
  const snapshot = () => page.evaluate((masks) => {
    if (document.querySelector('[aria-busy=true]') || document.getAnimations().some(a =>
      a.playState === 'running' && a.effect?.getTiming().iterations !== Infinity)) throw Error('unstable');
    if (masks.slice(1).some(selector => !document.querySelector(selector))) throw Error('missing-mask');
    const width = Math.max(document.documentElement.scrollWidth, innerWidth);
    const height = Math.max(document.documentElement.scrollHeight, innerHeight);
    if (width > 4096 || height > 16384 || width * height > 16_000_000) throw Error('oversize');
    const controls = Array.from(document.querySelectorAll('button,a[href],input,select,textarea,[role=button],[role=link],[tabindex]'));
    const nodes = Array.from(document.querySelectorAll<HTMLElement>('body,body *'));
    const gaps = new Set<string>();
    const elements = [];
    for (const el of nodes) {
      if (el.tagName === 'IFRAME') gaps.add('unsupported-frame');
      if (el.shadowRoot) gaps.add('shadow-root');
      if (masks.some(s => el.closest(s)) || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      const r = el.getBoundingClientRect();
      const x = Math.max(0, r.x + scrollX), y = Math.max(0, r.y + scrollY);
      const w = Math.min(width, r.right + scrollX) - x, h = Math.min(height, r.bottom + scrollY) - y;
      if (w <= 0 || h <= 0) continue;
      if (elements.length >= 400) { gaps.add('element-limit'); break; }
      const declared = el.dataset.component;
      const unique = declared && /^[\w.-]{1,80}$/.test(declared) &&
        document.querySelectorAll('[data-component="' + declared + '"]').length === 1;
      if (declared && !unique) gaps.add('ambiguous-component');
      const path: number[] = [];
      for (let n: Element | null = el; n?.parentElement; n = n.parentElement)
        path.push(Array.prototype.indexOf.call(n.parentElement.children, n));
      const style = getComputedStyle(el);
      if (['auto','scroll'].includes(style.overflowY) && el.scrollHeight > el.clientHeight) gaps.add('scroll-region');
      const role = el.getAttribute('role') || el.localName;
      elements.push({
        ...(el.dataset.variant && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/.test(el.dataset.variant)
          ? { variant: el.dataset.variant } : {}),
        elementKey: unique ? declared! : 'dom.' + path.reverse().join('.'),
        role: /^[a-z0-9-]{1,40}$/.test(role) ? role : 'element',
        target: el === document.body ? 'document' : 'control-' + controls.indexOf(el),
        bounds: { x: x / width, y: y / height, width: w / width, height: h / height },
        styles: { color: style.color, backgroundColor: style.backgroundColor, fontSize: style.fontSize,
          gap: style.gap, padding: style.padding, width: style.width, height: style.height,
          outlineStyle: el.matches(':focus-visible') ? style.outlineStyle : '' },
      });
    }
    return { width, height, elements, gaps: [...gaps] };
  }, masks);
  const before = await snapshot();
  const png = await page.screenshot({ fullPage: true, type: 'png', scale: 'css', timeout: 3000,
    mask: masks.map(s => page.locator(s)), maskColor: '#222222' });
  if (page.url() !== href || JSON.stringify(before) !== JSON.stringify(await snapshot())) throw Error('unstable');
  const { createHash } = await import('node:crypto');
  return { png, probe: { ...before, viewport: { width: pin.width, height: pin.height }, locale: pin.locale,
    sha256: createHash('sha256').update(png).digest('hex'), findings: layout.findings } };
}
