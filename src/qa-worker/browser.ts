import type { Viewport } from './viewports';
import { chromium, Route } from 'playwright';
import { randomUUID } from 'node:crypto';

export async function startBrowser() {
  const engine = await chromium.launch({
    chromiumSandbox: true,
    env: {
      HOME: process.env.HOME ?? '',
      PATH: process.env.PATH ?? '',
      ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot! } : {}),
    },
  });
  const open = async (pin?: Viewport) => {
    const context = await engine.newContext({
      serviceWorkers: 'block',
      acceptDownloads: false,
      ...(pin && {
        viewport: { width: pin.width, height: pin.height },
        deviceScaleFactor: pin.deviceScaleFactor,
        locale: pin.locale,
      }),
    });
    context.setDefaultTimeout(5000);
    const page = await context.newPage();
    const session = {
      page,
      tabId: randomUUID(),
      blocked: false,
      route: undefined as ((route: Route) => Promise<void>) | undefined,
      close: () => context.close(),
    };
    context.on('page', (popup) => {
      session.blocked = true;
      void popup.close().catch(() => console.warn('Popup already closed'));
    });
    await context.routeWebSocket('**/*', (socket) => {
      session.blocked = true;
      return socket.close();
    });
    await context.route('**/*', async (route) => {
      try {
        if (!session.blocked && session.route) return await session.route(route);
      } catch {
        // Never log browser errors containing page or request data.
      }
      session.blocked = true;
      await route.abort().catch(() => console.warn('Blocked request already closed'));
    });
    return session;
  };
  return Object.assign(open, { close: () => engine.close() });
}

export type Session = Awaited<ReturnType<Awaited<ReturnType<typeof startBrowser>>>>;

export async function verify(session: Session, selector: string, text: string, deadline: number) {
  const element = session.page.locator(selector);
  await element.waitFor({ state: 'visible', timeout: deadline });
  if (!(await element.isEnabled())) return 'disabled';
  return element.evaluate((node, expected) => {
    if ((node as HTMLElement).innerText.trim() !== expected) return 'text';
    const rect = node.getBoundingClientRect();
    if (rect.left < 0 || rect.top < 0 || rect.right > innerWidth || rect.bottom > innerHeight)
      return 'viewport';
    for (let parent: Element | null = node; parent; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      if (Number(style.opacity) === 0 || style.visibility !== 'visible') return 'hidden';
      const bounds = parent.getBoundingClientRect();
      if (
        (style.overflowX !== 'visible' &&
          (bounds.left > rect.left ||
            bounds.right < rect.right ||
            node.scrollWidth > node.clientWidth)) ||
        (style.overflowY !== 'visible' &&
          (bounds.top > rect.top ||
            bounds.bottom < rect.bottom ||
            node.scrollHeight > node.clientHeight))
      )
        return 'clipped';
    }
    const range = document.createRange();
    range.selectNodeContents(node);
    for (const box of range.getClientRects()) {
      for (const point of [0.1, 0.5, 0.9]) {
        if (
          !node.contains(
            document.elementFromPoint(box.x + box.width * point, box.y + box.height / 2),
          )
        )
          return 'occluded';
      }
    }
    return '';
  }, text);
}

// Only transmit geometry, never pixels, attributes, text or input values.
export function frame(session: Session) {
  return session.page.evaluate(() =>
    Array.from(document.querySelectorAll('button,input,select,p,h1,h2,a,[role]'))
      .slice(0, 150)
      .map((node) => {
        const { x, y, width, height } = node.getBoundingClientRect();
        return [x, y, width, height].map(Math.round);
      }),
  );
}
