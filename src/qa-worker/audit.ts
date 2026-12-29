import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { Page } from 'playwright';
import { isUUID } from 'class-validator';
import { inspectAuditPage } from './layout-check';
import { startBrowser } from './browser';

interface AuditTarget {
  projectId: string; jobId: string; unitId: string; lease: string; environmentId: string;
  origin: string; path: string; persona: string; state: string; consent: boolean;
  width: number; height: number; locale: string; theme: 'light'|'dark';
}

// A host with an approved, authenticated page passes it directly. The CLI only opens guest pages.
export async function captureAuditVisit(target: AuditTarget, page?: Page) {
  const { projectId,jobId,unitId,lease,environmentId,origin,path,persona,state,width,height,theme,locale } = target;
  const token = process.env.ARC_TODO_TOKEN, api = new URL(process.env.QA_WORKER_API ?? '');
  if (!token || !isUUID(projectId) || target.consent !== true ||
      (api.protocol !== 'https:' && api.hostname !== '127.0.0.1') ||
      ![width,height].every(n => Number.isInteger(n) && n >= 100 && n <= 4096)) throw Error('Configuration required');
  const prefix = '/projects/' + projectId + '/generation/';
  async function post(path: string, body: object) {
    const upload = body instanceof FormData;
    const response = await fetch(api.origin + prefix + path, {
      method:'POST', redirect:'error', signal:AbortSignal.timeout(15000),
      headers: { authorization:'Bearer ' + token, ...(!upload && {'content-type':'application/json'}) },
      body:upload ? body : JSON.stringify(body),
    });
    if (!response.ok) throw Error('Capture denied');
    return response.json();
  }
  const binding = { jobId, unitId, lease };
  const approve = () => post('design-audit/approval',{...binding,environmentId,origin,path,persona});
  const approval = await approve();
  async function inspect(current: Page, blocked: () => boolean) {
    const {png,probe} = await inspectAuditPage(current,approval,persona);
    if (blocked() || probe.viewport.width !== width || probe.viewport.height !== height || probe.locale !== locale ||
        approval.environmentHash !== (await approve()).environmentHash) throw Error('Capture changed');
    const prepared = await post('asset',{...binding,operation:'prepare',requestId:randomUUID(),
      metadata:{purpose:'screenshot',mime:'image/png',masked:true,sanitized:true,complete:true,consent:true,
        size:png.length,sha256:probe.sha256}});
    const id = prepared.transferPath.split('/').pop();
    if (!isUUID(id)) throw Error('Invalid upload');
    const file = new FormData();
    file.append('file',new Blob([new Uint8Array(png)],{type:'image/png'}),'masked.png');
    await post('transfer/' + id,file);
    const asset = await post('asset',{...binding,operation:'finalize',requestId:randomUUID(),ref:prepared.ref});
    return {path,state,width,sourceRef:asset.ref,probe};
  }
  if (page) return inspect(page,() => false);
  if (persona !== 'guest' || state !== 'page') throw Error('Provide the approved page for this persona or state');
  const open = await startBrowser();
  try {
    const session = await open({width,height,locale,deviceScaleFactor:1,browser:'chromium',zoom:1,setupRef:'audit'});
    await session.page.emulateMedia({colorScheme:theme});
    let initial = true;
    session.route = async route => {
      const request = route.request();
      const url = new URL(request.url());
      const document = initial && request.isNavigationRequest() && request.url() === origin + path;
      const resource = ['stylesheet','script','image','font'].includes(request.resourceType()) &&
        /\.(css|m?js|png|jpe?g|webp|svg|ico|woff2?|ttf)$/i.test(url.pathname);
      if (request.method() !== 'GET' || url.origin !== origin || url.username || url.password ||
          request.redirectedFrom() || (!document && !resource)) throw Error('Unapproved request');
      initial = false;
      const response = await route.fetch({maxRedirects:0,timeout:5000});
      if (!response.ok()) throw Error('Unavailable');
      await route.fulfill({response});
    };
    const response = await session.page.goto(origin + path,{timeout:10000});
    if (!response?.ok() || session.blocked) throw Error('Unavailable');
    return await inspect(session.page,() => session.blocked);
  } finally { await open.close(); }
}

if (require.main === module) {
  void readFile(process.argv[2],'utf8').then(value => captureAuditVisit(JSON.parse(value))).then(
    visit => process.stdout.write(JSON.stringify(visit) + '\n'),
    () => { console.error('Capture unavailable. Check the approved guest page, consent and lease.'); process.exitCode = 1; });
}
