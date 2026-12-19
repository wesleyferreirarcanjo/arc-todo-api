import type { Job, Action } from './dispatch';
import { Session, frame } from './browser';
import { createHash } from 'node:crypto';
export async function screenshot(session: Session, job: Job, action: Action) {
  const page = session.page;
  const url = (path: string) => {
    const dest = new URL(path, job.environment.origins[0]);
    if (dest.origin !== job.environment.origins[0] || dest.username || dest.password)
      throw Error('destination');
    return dest.href;
  };
  if (session.blocked || job.environment.kind !== 'test' || !Array.isArray(action.reviewedPages))
    return;
  try {
    const href = page.url();
    const reviewed = action.reviewedPages.find(
      (p) => p.path.startsWith('/') && url(p.path) === href,
    );
    if (!reviewed || !Array.isArray(reviewed.mask)) return;
    const mask = [
      page.locator(
        'input,textarea,select,[contenteditable],iframe,canvas,video,[data-sensitive],[data-private],[data-dynamic],[autocomplete]',
      ),
    ];
    for (const selector of reviewed.mask) {
      const field = page.locator(selector);
      if (!(await field.count())) return;
      mask.push(field);
    }
    const bytes = await page.screenshot({
      type: 'png',
      scale: 'css',
      mask,
      maskColor: '#222222',
      timeout: 2000,
    });
    if (!session.blocked && page.url() === href && bytes.length <= 675000)
      return bytes.toString('base64');
  } catch {
    console.warn('QA screenshot unavailable');
  }
}

export async function publish(
  post: (path: string, data: object) => Promise<unknown>,
  session: Session,
  job: Job,
  action: Action,
) {
  const path = job.runId + '/live';
  const scope = { branchId: job.branchId, tabId: session.tabId };
  try {
    if (session.blocked || !(await post(path, scope))) return;
    const state = createHash('sha256')
      .update(JSON.stringify([session.page.url(), await frame(session)]))
      .digest('hex');
    await post(path, { ...scope, state, frame: await screenshot(session, job, action) });
  } catch {
    console.warn('QA live frame unavailable');
  }
}
