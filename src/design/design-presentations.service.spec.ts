import assert from 'node:assert/strict';
import type { Repository } from 'typeorm';
import type { MinioStorageService } from '../storage/minio-storage.service';
import type { ProjectDesignPresentation } from './design-presentation.entity';
import { DesignPresentationsService } from './design-presentations.service';
import type { DesignRenderService } from './design-render.service';
import type { DesignService } from './design.service';
import type { ProjectDesignPage } from './project-design-page.entity';

/** Build, missing-board warning, stale flip and file cleanup with renderer and storage mocked (#arc-1068). */
async function run() {
  const D = 'd0000000-0000-4000-8000-000000000000';
  const P1 = '10000000-0000-4000-8000-000000000001';
  const P2 = '10000000-0000-4000-8000-000000000002';
  const pages = [
    { id: P1, designId: D, version: 1, doc: { nodes: [{ id: 'wide', type: 'board', w: 1440 }, { id: 'phone', type: 'board', w: 375 }] } },
    { id: P2, designId: D, version: 4, doc: { nodes: [{ id: 'gone-soon', type: 'board', w: 800 }] } },
  ] as unknown as ProjectDesignPage[];
  const rows: ProjectDesignPresentation[] = [];
  const has = (r: Record<string, unknown>, where: Record<string, unknown>) =>
    Object.entries(where).every(([k, v]) =>
      v && typeof v === 'object' && '_value' in v ? (v as { _value: unknown[] })._value.includes(r[k]) : r[k] === v,
    );
  const repo = {
    create: (x: object) => ({ id: 'a0000000-0000-4000-8000-00000000000a', builtAt: null, builtSlides: null, bucket: null, sizeBytes: '0', ...x }),
    save: async (x: ProjectDesignPresentation) => {
      if (!rows.includes(x)) rows.push(x);
      return x;
    },
    findOne: async ({ where }: { where: Record<string, unknown> }) =>
      rows.find((r) => has(r as unknown as Record<string, unknown>, where)) ?? null,
    find: async ({ where }: { where: Record<string, unknown> }) =>
      rows.filter((r) => has(r as unknown as Record<string, unknown>, where)),
    delete: async (id: string) => void rows.splice(rows.findIndex((r) => r.id === id), 1),
  } as unknown as Repository<ProjectDesignPresentation>;
  const pageRepo = {
    find: async ({ where }: { where: Record<string, unknown> }) =>
      pages.filter((p) => has(p as unknown as Record<string, unknown>, where)),
  } as unknown as Repository<ProjectDesignPage>;
  const design = { requireDesign: async () => ({ id: D }) } as unknown as DesignService;
  let html = '';
  const render = {
    boardPng: async (_d: string, _n: unknown, boardId: string) => ({
      image: Buffer.from(boardId),
      w: boardId === 'phone' ? 375 : 1440,
      h: boardId === 'phone' ? 4000 : 900,
    }),
    pdfFromHtml: async (h: string) => ((html = h), Buffer.from('%PDF')),
  } as unknown as DesignRenderService;
  const written = new Set<string>();
  const quota: [number, number][] = [];
  let failOn = '';
  const storage = {
    getR2Bucket: () => 'r2',
    withR2Space: async (bytes: number, write: (bucket: string, tx: object) => Promise<void>, replaced: number) => {
      quota.push([bytes, replaced]);
      return write('r2', { save: async () => undefined });
    },
    putObject: async (key: string, _b: Buffer, _t: string, bucket?: string) => {
      if (failOn && key.endsWith(failOn)) throw new Error('down');
      written.add(`${bucket ?? 'minio'}:${key}`);
    },
    deleteObjects: async (refs: { objectKey: string; bucket?: string }[]) =>
      refs.forEach((r) => written.delete(`${r.bucket ?? 'minio'}:${r.objectKey}`)),
  } as unknown as MinioStorageService;

  const svc = new DesignPresentationsService(repo, pageRepo, design, render, storage);
  const created = await svc.create('u', 'o', 'p', { title: 'Client review' });
  const id = created.id;
  assert.equal(created.stale, true);

  const updated = await svc.update('u', 'o', 'p', id, {
    slides: [{ page_id: P1, caption: '<b>x</b>' }, { page_id: P1, board_id: 'phone' }, { page_id: P2, board_id: 'gone-soon' }],
  });
  assert.equal(updated.slides[0].board_id, 'wide', 'default pick is the widest board');
  await assert.rejects(svc.update('u', 'o', 'p', id, { slides: [{ page_id: P1, board_id: 'nope' }] }), /top-level board/);

  // The board on page 2 disappears before the build.
  (pages[1].doc as { nodes: unknown[] }).nodes = [];
  const built = await svc.build('u', 'o', 'p', id);
  assert.equal(built.slide_count, 2);
  assert.deepEqual(built.warnings, ['Slide 3 was removed from the design.']);
  const prefix = `designs/${D}/presentations/${id}`;
  assert.deepEqual([...written].sort(), [
    `r2:${prefix}/deck.pdf`,
    `r2:${prefix}/slide-1.png`,
    `r2:${prefix}/slide-2.png`,
  ]);
  const size = Buffer.from('%PDFwidephone').length;
  assert.deepEqual(quota, [[size, 0]]);
  assert.equal(rows[0].sizeBytes, String(size));
  assert.ok(html.includes('&#60;b&#62;x&#60;/b&#62;'), 'captions are escaped in the PDF');

  // Drop the removed slide: the deck now matches its build.
  await svc.update('u', 'o', 'p', id, { slides: updated.slides.slice(0, 2) });
  assert.equal((await svc.get('u', 'o', 'p', id)).stale, false);
  assert.deepEqual((await svc.getBuilt(id))?.slides.map((s) => Object.keys(s).sort()), [
    ['caption', 'h', 'n', 'w'],
    ['caption', 'h', 'n', 'w'],
  ]);
  pages[0].version = 2;
  assert.equal((await svc.get('u', 'o', 'p', id)).stale, true, 'a page version bump makes the deck stale');

  // A failed rebuild keeps the files the last build points at; a good one counts them as replaced.
  failOn = 'deck.pdf';
  await assert.rejects(svc.build('u', 'o', 'p', id));
  assert.equal(written.size, 3);
  failOn = '';
  // A deck built before the move leaves MinIO when it is rebuilt.
  rows[0].bucket = null;
  for (const k of [...written]) written.add(k.replace('r2:', 'minio:'));
  await svc.build('u', 'o', 'p', id);
  assert.ok([...written].every((k) => k.startsWith('r2:')) && written.size === 3);
  await svc.update('u', 'o', 'p', id, { slides: updated.slides.slice(0, 1) });
  await svc.build('u', 'o', 'p', id);
  assert.deepEqual(quota.at(-1), [Buffer.from('%PDFwide').length, size]);
  assert.deepEqual([...written].sort(), [`r2:${prefix}/deck.pdf`, `r2:${prefix}/slide-1.png`]);

  await svc.remove('u', 'o', 'p', id);
  assert.equal(written.size, 0, 'files are gone after delete');
  assert.equal(rows.length, 0);
  console.log('design-presentations.service checks passed');
}

if (require.main === module) {
  run().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
