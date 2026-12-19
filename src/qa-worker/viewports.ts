import type { Page } from 'playwright';

export type ViewportPlan = {
  widths?: number[];
  discover?: boolean;
  maxWidths?: number;
  height?: number;
  deviceScaleFactor?: number;
  locale?: string;
};
export type Viewport = Required<Pick<ViewportPlan, 'height' | 'deviceScaleFactor' | 'locale'>> & {
  width: number;
  browser: 'chromium';
  zoom: 1;
  setupRef: string;
};
export type Discovery = { widths: number[]; issues: string[] };
export async function discover(page: Page): Promise<Discovery> {
  try {
    return await page.evaluate(() => {
      const widths = new Set<number>(),
        issues = new Set<string>(),
        visited = new Set<CSSStyleSheet>();
      // Media queries use the browser's initial font, independent of author root styles.
      let lo = 0,
        hi = innerWidth * 2;
      for (let i = 0; i < 32; i++) {
        const mid = (lo + hi) / 2;
        if (matchMedia('(min-width: ' + mid + 'em)').matches) lo = mid;
        else hi = mid;
      }
      const basis = Math.round((innerWidth / lo) * 100) / 100;
      function parse(media: MediaList) {
        for (const query of Array.from(media)) {
          if (/^print\b/i.test(query) || !/\bwidth\b/i.test(query)) continue;
          const patterns = [
            /(?:^|[\s(])(?:min-|max-)?width\s*(?::|[<>]=?|=)\s*([\d.]+)(px|r?em)\b/gi,
            /([\d.]+)(px|r?em)\s*(?:[<>]=?|=)\s*width\b/gi,
          ];
          let found = false;
          for (const pattern of patterns)
            for (const [, value, unit] of query.matchAll(pattern)) {
              found = true;
              const px = Number(value) * (unit.toLowerCase() === 'px' ? 1 : basis);
              if (!Number.isSafeInteger(Math.ceil(px) + 1)) {
                issues.add('unsupported-query');
                continue;
              }
              for (const w of [
                Math.floor(px) - 1,
                Math.floor(px),
                Math.ceil(px),
                Math.ceil(px) + 1,
              ]) {
                if (widths.size < 512) widths.add(w);
                else issues.add('discovery-limit');
              }
            }
          if (!found) issues.add('unsupported-query');
        }
      }
      function rules(list: CSSRuleList) {
        for (const rule of Array.from(list)) {
          if (rule instanceof CSSImportRule) {
            parse(rule.media);
            if (rule.styleSheet) sheet(rule.styleSheet);
            else issues.add('unreadable-stylesheet');
          } else if (rule instanceof CSSContainerRule) issues.add('container-only');
          else if (rule instanceof CSSGroupingRule || rule instanceof CSSStyleRule) {
            if (rule instanceof CSSMediaRule) parse(rule.media);
            rules(rule.cssRules);
          }
        }
      }
      function sheet(style: CSSStyleSheet) {
        if (visited.has(style) || style.disabled) return;
        visited.add(style);
        try {
          parse(style.media);
          rules(style.cssRules);
        } catch {
          issues.add('unreadable-stylesheet');
        }
      }
      for (const style of [...Array.from(document.styleSheets), ...document.adoptedStyleSheets])
        sheet(style);
      return { widths: [...widths].sort((a, b) => a - b), issues: [...issues] };
    });
  } catch {
    return { widths: [], issues: ['discovery-failed'] };
  }
}
