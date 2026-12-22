import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Browser } from 'puppeteer-core';
import { In, IsNull, Not, Repository } from 'typeorm';
import { resolveChromePath } from '../seo/seo-lighthouse.service';
import { MinioStorageService } from '../storage/minio-storage.service';
import {
  Box,
  DESIGN_RENDER_MAX_H,
  DESIGN_RENDERER_VERSION,
  Lru,
  NodeGeometry,
  boardRevision,
  clampRegion,
  collectRefs,
  diffGeometry,
  outlineNodes,
  sha,
} from './design-render.util';
import { DesignService } from './design.service';
import { InspectDesignDto } from './dto/inspect-design.dto';
import { DesignFontFace } from './design-paint.util';
import { ProjectDesignAsset } from './project-design-asset.entity';
import { ProjectDesignComponent } from './project-design-component.entity';

/** What the web render surface returns (src/components/design/DesignRenderSurface.tsx). */
interface SurfaceResult {
  width: number;
  height: number;
  nodes: NodeGeometry[];
  findings: unknown[];
  pointer?: { kind: 'hover' | 'press'; selector: string };
  resolved?: Record<string, unknown>;
  unsupported: string[];
}

interface Rendered {
  surface: SurfaceResult;
  image?: Buffer;
  /** Board-relative area the image shows. */
  bounds?: Box;
}

const MAX_ASSET_BYTES = 32 * 1024 * 1024;
const MAX_IN_FLIGHT = 2;
const RENDER_TIMEOUT_MS = 15_000;
const FONT_HOSTS = ['https://fonts.googleapis.com/', 'https://fonts.gstatic.com/'];
/** Presentation slides render at twice the board size so PDF and slideshow text stays sharp. */
const SLIDE_SCALE = 2;
const PDF_FOOTER =
  '<div style="width:100%;font-size:9px;color:#666;text-align:right;padding:0 10mm">' +
  '<span class="pageNumber"></span> / <span class="totalPages"></span></div>';

const label = (a: ProjectDesignAsset) => (a.font ? `Font ${a.font.family}` : `Image ${a.id}`);

const componentJob = (c: ProjectDesignComponent) => ({
  id: c.id,
  name: c.name,
  path: c.path,
  main_page_id: c.mainPageId,
  main_node_id: c.mainNodeId,
  tree: c.tree,
  deleted_at: c.deletedAt,
  updated_at: c.updatedAt,
});

/**
 * Saved-board inspection in an isolated headless browser that runs the web Preview renderer.
 * Every read checks project membership first; caches hold no per-user data and are keyed by
 * project, page, dependency revision, renderer and request, so a revoked reader gets nothing.
 */
@Injectable()
export class DesignRenderService implements OnModuleDestroy {
  private readonly logger = new Logger(DesignRenderService.name);
  private browser: Promise<Browser> | null = null;
  private inFlight = 0;
  // ponytail: process-local caches; several API replicas each keep their own. Upgrade: Redis/MinIO keyed the same way.
  private readonly renders = new Lru<Rendered>(64);
  private readonly geometry = new Lru<NodeGeometry[]>(256);

  constructor(
    private readonly design: DesignService,
    @InjectRepository(ProjectDesignComponent)
    private readonly componentRepo: Repository<ProjectDesignComponent>,
    @InjectRepository(ProjectDesignAsset)
    private readonly assetRepo: Repository<ProjectDesignAsset>,
    private readonly storage: MinioStorageService,
  ) {}

  async onModuleDestroy() {
    const browser = await this.browser?.catch(() => null);
    await browser?.close().catch(() => undefined);
  }

  async outline(
    userId: string,
    orgId: string,
    projectId: string,
    pageId: string,
    boardId?: string,
    depth?: number,
  ) {
    const d = await this.design.requireDesign(userId, orgId, projectId);
    const page = await this.design.requirePage(d, pageId);
    const nodes = (page.doc?.nodes ?? []) as { id?: string }[];
    const chosen = boardId ? nodes.filter((n) => n.id === boardId) : nodes;
    if (boardId && !chosen.length) throw new NotFoundException('Board not found on this page');
    return {
      page_id: page.id,
      version: page.version,
      nodes: outlineNodes(chosen, depth ?? 64),
    };
  }

  async inspect(
    userId: string,
    orgId: string,
    projectId: string,
    pageId: string,
    dto: InspectDesignDto,
  ) {
    if (dto.source === 'live') {
      if (!dto.session_id || !dto.draft_revision) {
        throw new BadRequestException('Live inspection needs session_id and draft_revision.');
      }
      await this.design.requireDesign(userId, orgId, projectId);
      // Live snapshots come only from a paired, consenting editor; saved pixels are never substituted.
      throw new ConflictException(
        'This live session is not shared or has expired. Ask the designer to share Preview again.',
      );
    }

    const d = await this.design.requireDesign(userId, orgId, projectId);
    const page = await this.design.requirePage(d, pageId);
    const nodes = (page.doc?.nodes ?? []) as Record<string, unknown>[];
    const board = nodes.find(
      (n) => n.id === dto.board_id && (n.type === 'board' || n.type === 'instance'),
    );
    if (!board) throw new NotFoundException('Board not found on this page');

    const all = await this.componentRepo.find({ where: { designId: d.id } });
    const byId = new Map(all.map((c) => [c.id, c]));
    // Mains on this page win over stored snapshots, so their own trees count as dependencies too.
    const refs = collectRefs({ children: [board, ...nodes.filter((n) => n.mainComponentId)] }, byId);
    const used = refs.componentIds.map((id) => byId.get(id)!);
    // A font added later changes the drawing without changing the page.
    const fontRows = await this.fontRows(d.id, refs.fontFamilies);
    const revision = boardRevision(page.version, [...used, ...fontRows.map((f) => ({ id: f.id, updatedAt: f.createdAt }))]);
    const state = dto.state ? { kind: dto.state.kind, nodeId: dto.state.node_id } : undefined;
    const request = {
      board: dto.board_id,
      width: dto.width ?? null,
      variant: dto.variant ?? null,
      state: state ?? null,
      timeMs: dto.time_ms ?? null,
    };
    const scope = `${projectId}|${page.id}|${DESIGN_RENDERER_VERSION}|${JSON.stringify(request)}`;
    const base = { source: 'saved' as const, revision, board_id: dto.board_id };

    if (dto.since && dto.since === revision) {
      return { ...base, unchanged: true };
    }

    const wantImage = dto.image !== false;
    const region = dto.region;
    const key = sha(
      `${scope}|${revision}|${wantImage}|${JSON.stringify(region ?? null)}|${dto.since ?? ''}|${(dto.node_ids ?? []).join(',')}`,
    );
    let hit = this.renders.get(key);
    const cached = !!hit;
    if (!hit) {
      const assets = await this.loadAssets(d.id, refs.assetIds, refs.fontFamilies);
      hit = await this.render(
        {
          doc: { schema: 1, nodes },
          components: used.map(componentJob),
          boardId: dto.board_id,
          width: dto.width,
          variant: dto.variant,
          state,
          assets: assets.data,
          fonts: assets.fonts,
          nodeIds: dto.node_ids,
        },
        wantImage ? { region, since: dto.since } : null,
        scope,
      );
      hit.surface.unsupported.push(...assets.notes);
      if (dto.time_ms) {
        hit.surface.unsupported.push(
          'Animation timestamps need the animation player; this is the resting state.',
        );
      }
      this.renders.set(key, hit);
    }
    this.geometry.set(sha(`${scope}|${revision}`), hit.surface.nodes);

    const s = hit.surface;
    const out: Record<string, unknown> = {
      ...base,
      cached,
      width: s.width,
      height: s.height,
      findings: s.findings,
      unsupported: s.unsupported,
      missing_components: refs.missingComponentIds,
    };
    if (dto.node_ids) out.nodes = s.resolved;
    if (dto.since) {
      const before = this.geometry.get(sha(`${scope}|${dto.since}`));
      const diff = before ? diffGeometry(before, s.nodes) : null;
      if (diff && !diff.region) return { ...out, unchanged: true };
      out.changed_node_ids = diff?.changedIds;
      out.refresh = diff ? 'region' : 'full';
      if (!diff) out.refresh_reason = 'The earlier revision is no longer cached, so the whole board is returned.';
    }
    if (hit.image) {
      out.bounds = hit.bounds;
      out.image_base64 = hit.image.toString('base64');
      out.image_bytes = hit.image.length;
    }
    return out;
  }

  /**
   * PNG of one saved top-level board at its own width and twice its pixel density, for presentations.
   * Callers have already checked membership; the cache is skipped because builds are rare.
   */
  async boardPng(
    designId: string,
    nodes: Record<string, unknown>[],
    boardId: string,
  ): Promise<{ image: Buffer; w: number; h: number }> {
    const board = nodes.find((n) => n.id === boardId && n.type === 'board');
    if (!board) throw new NotFoundException('Board not found on this page');
    const all = await this.componentRepo.find({ where: { designId } });
    const byId = new Map(all.map((c) => [c.id, c]));
    const refs = collectRefs({ children: [board, ...nodes.filter((n) => n.mainComponentId)] }, byId);
    const assets = await this.loadAssets(designId, refs.assetIds, refs.fontFamilies);
    const hit = await this.render(
      {
        doc: { schema: 1, nodes },
        components: refs.componentIds.map((id) => componentJob(byId.get(id)!)),
        boardId,
        assets: assets.data,
        fonts: assets.fonts,
      },
      {},
      `present|${designId}`,
      SLIDE_SCALE,
    );
    if (!hit.image || !hit.bounds) throw new ServiceUnavailableException('The board could not be rendered.');
    return { image: hit.image, w: hit.bounds.w, h: hit.bounds.h };
  }

  /** Print self-contained HTML (data-URI images only, no network) to an A4 PDF with page numbers. */
  async pdfFromHtml(html: string): Promise<Buffer> {
    if (this.inFlight >= MAX_IN_FLIGHT) {
      throw new ServiceUnavailableException('Design rendering is busy. Try again in a moment.');
    }
    this.inFlight++;
    const browser = await this.launch().catch((e) => {
      this.inFlight--;
      throw e;
    });
    const context = await browser.createBrowserContext();
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(RENDER_TIMEOUT_MS * 4);
      await page.setRequestInterception(true);
      page.on('request', (req) => void (req.url().startsWith('data:') ? req.continue() : req.abort('blockedbyclient')));
      await page.setContent(html, { waitUntil: 'load' });
      return Buffer.from(
        await page.pdf({
          printBackground: true,
          preferCSSPageSize: true,
          displayHeaderFooter: true,
          headerTemplate: '<span></span>',
          footerTemplate: PDF_FOOTER,
          timeout: RENDER_TIMEOUT_MS * 4,
        }),
      );
    } catch (error) {
      this.logger.warn(`Design PDF failed: ${(error as Error).message}`);
      throw new ServiceUnavailableException('The PDF could not be made in time. Try again in a moment.');
    } finally {
      this.inFlight--;
      await context.close().catch((e: Error) => this.logger.warn(`PDF context close failed: ${e.message}`));
    }
  }

  private async fontRows(designId: string, families: string[]): Promise<ProjectDesignAsset[]> {
    if (!families.length) return [];
    const rows = await this.assetRepo.find({ where: { designId, font: Not(IsNull()) } });
    return rows.filter((r) => families.includes(r.font!.family));
  }

  private async loadAssets(designId: string, ids: string[], families: string[]) {
    const data: Record<string, string> = {};
    const fonts: (DesignFontFace & { src: string })[] = [];
    const notes: string[] = [];
    // Fonts first: a missing picture leaves one gap, a missing font moves every line.
    const fontRows = await this.fontRows(designId, families);
    const pictures = ids.length ? await this.assetRepo.find({ where: { designId, id: In(ids) } }) : [];
    const rows = [...fontRows, ...pictures];
    let total = 0;
    for (const row of rows) {
      if (total + row.sizeBytes > MAX_ASSET_BYTES) {
        notes.push(`${label(row)} was left out: the board's images and fonts exceed 32 MB.`);
        continue;
      }
      try {
        const { stream } = await this.storage.getObjectStream(row.objectKey, row.bucket ?? undefined);
        const chunks: Buffer[] = [];
        for await (const chunk of stream) chunks.push(chunk as Buffer);
        const buf = Buffer.concat(chunks);
        total += buf.length;
        const src = `data:${row.mime};base64,${buf.toString('base64')}`;
        if (row.font) fonts.push({ ...row.font, src });
        else data[row.id] = src;
      } catch (error) {
        this.logger.warn(`Design asset ${row.id} unavailable: ${(error as Error).message}`);
        notes.push(`${label(row)} could not be loaded from storage.`);
      }
    }
    for (const id of ids) if (!rows.some((r) => r.id === id)) notes.push(`Image ${id} is not in this design.`);
    return { data, fonts, notes };
  }

  private launch(): Promise<Browser> {
    if (!this.browser) {
      this.browser = import('puppeteer-core')
        .then(({ default: puppeteer }) =>
          puppeteer.launch({
            executablePath: resolveChromePath(),
            headless: true,
            args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--font-render-hinting=none'],
          }),
        )
        .then((browser) => {
          browser.on('disconnected', () => (this.browser = null));
          return browser;
        })
        .catch((error: Error) => {
          this.browser = null;
          this.logger.warn(`Design renderer could not start Chrome: ${error.message}`);
          throw new ServiceUnavailableException('Chrome is not available on the server for Design rendering.');
        });
    }
    return this.browser;
  }

  private async render(
    job: Record<string, unknown>,
    /** Clip: explicit region, else the changed area since a cached revision, else the board. */
    capture: { region?: Box; since?: string } | null,
    scope: string,
    deviceScaleFactor = 1,
  ): Promise<Rendered> {
    const url = process.env.DESIGN_RENDER_URL;
    if (!url) throw new ServiceUnavailableException('Design rendering is not configured (DESIGN_RENDER_URL).');
    if (this.inFlight >= MAX_IN_FLIGHT) {
      throw new ServiceUnavailableException('Design rendering is busy. Try again in a moment.');
    }
    this.inFlight++;
    const browser = await this.launch().catch((e) => {
      this.inFlight--;
      throw e;
    });
    const context = await browser.createBrowserContext();
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(RENDER_TIMEOUT_MS);
      const origin = new URL(url).origin + '/';
      await page.setRequestInterception(true);
      page.on('request', (req) => {
        const target = req.url();
        const allowed =
          target.startsWith(origin) ||
          target.startsWith('data:') ||
          target.startsWith('blob:') ||
          FONT_HOSTS.some((h) => target.startsWith(h));
        // API calls and every other host are blocked: the page only sees what the job injects.
        void (allowed && !target.startsWith(origin + 'api/') ? req.continue() : req.abort('blockedbyclient'));
      });
      await page.setViewport({ width: 1280, height: 800, deviceScaleFactor });
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => typeof (window as { arcDesignRender?: unknown }).arcDesignRender === 'function');
      const surface = (await page.evaluate(
        (j) => (window as unknown as { arcDesignRender: (x: unknown) => Promise<unknown> }).arcDesignRender(j),
        job,
      )) as SurfaceResult;
      if (surface.height > DESIGN_RENDER_MAX_H) {
        surface.unsupported.push(`The board is taller than ${DESIGN_RENDER_MAX_H} px; the image stops there.`);
      }
      if (!capture) return { surface };

      if (surface.pointer) {
        await page.hover(surface.pointer.selector);
        if (surface.pointer.kind === 'press') await page.mouse.down();
        await page.evaluate(() => document.getAnimations().forEach((a) => a.finish()));
      }
      const board = { w: surface.width, h: Math.min(surface.height, DESIGN_RENDER_MAX_H) };
      const want = capture;
      let area: Box | null = { x: 0, y: 0, ...board };
      if (want.region) {
        area = clampRegion(want.region, board);
        if (!area) throw new BadRequestException('The region is outside the board.');
      } else if (want.since) {
        const before = this.geometry.get(sha(`${scope}|${want.since}`));
        const diff = before ? diffGeometry(before, surface.nodes) : null;
        if (diff?.region) area = clampRegion(diff.region, board) ?? area;
        else if (diff) area = null;
      }
      if (!area) return { surface };
      const image = Buffer.from(
        await page.screenshot({
          type: 'png',
          clip: { x: area.x, y: area.y, width: area.w, height: area.h },
          captureBeyondViewport: true,
          omitBackground: true,
        }),
      );
      return { surface, image, bounds: area };
    } catch (error) {
      if (error instanceof BadRequestException || error instanceof ServiceUnavailableException) throw error;
      this.logger.warn(`Design render failed: ${(error as Error).message}`);
      throw new ServiceUnavailableException(
        (error as Error).message === 'Board not found on this page.'
          ? 'Board not found on this page'
          : 'The board could not be rendered in time. Try again in a moment.',
      );
    } finally {
      this.inFlight--;
      await context.close().catch((e: Error) => this.logger.warn(`Render context close failed: ${e.message}`));
    }
  }
}
