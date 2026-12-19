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
