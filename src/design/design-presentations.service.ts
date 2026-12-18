import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Readable } from 'node:stream';
import { In, Repository } from 'typeorm';
import { MinioStorageService } from '../storage/minio-storage.service';
import { ProjectDesignPresentation } from './design-presentation.entity';
import {
  BuiltSlide,
  PresentationSlide,
  deckHtml,
  defaultBoardId,
  isStale,
} from './design-presentation.util';
import { DesignRenderService } from './design-render.service';
import { DesignService } from './design.service';
import { CreatePresentationDto, PresentationSlideDto, UpdatePresentationDto } from './dto/presentation.dto';
import { ProjectDesignPage } from './project-design-page.entity';
import { ProjectDesign } from './project-design.entity';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOT_FOUND = 'Presentation not found';

type Node = Record<string, unknown>;
const topBoards = (page: ProjectDesignPage) =>
  ((page.doc?.nodes ?? []) as Node[]).filter((n) => n.type === 'board' && typeof n.id === 'string');

/**
 * Member-side presentations (#arc-1068). A build freezes each slide to a PNG plus one PDF in storage;
 * nothing an outsider reads is computed from the live design.
 */
@Injectable()
export class DesignPresentationsService {
  constructor(
    @InjectRepository(ProjectDesignPresentation)
    private readonly repo: Repository<ProjectDesignPresentation>,
    @InjectRepository(ProjectDesignPage)
    private readonly pageRepo: Repository<ProjectDesignPage>,
    private readonly design: DesignService,
    private readonly render: DesignRenderService,
    private readonly storage: MinioStorageService,
  ) {}

  static prefix(designId: string, id: string) {
    return `designs/${designId}/presentations/${id}`;
  }

  async list(userId: string, orgId: string, projectId: string) {
    const d = await this.design.requireDesign(userId, orgId, projectId);
    const rows = await this.repo.find({ where: { designId: d.id }, order: { updatedAt: 'DESC' } });
    const versions = await this.pageVersions(rows.flatMap((r) => r.slides));
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      slide_count: r.slides.length,
      built_at: r.builtAt,
      stale: isStale(r.slides, r.builtSlides, versions),
    }));
  }

  async create(userId: string, orgId: string, projectId: string, dto: CreatePresentationDto) {
    const d = await this.design.requireDesign(userId, orgId, projectId);
    const title = dto.title.trim();
    if (!title) throw new BadRequestException('Title is required');
    const row = await this.repo.save(this.repo.create({ designId: d.id, title, slides: [], createdBy: userId }));
    return this.view(row);
  }

  async get(userId: string, orgId: string, projectId: string, id: string) {
    const { row } = await this.require(userId, orgId, projectId, id);
    return this.view(row);
  }

  async update(userId: string, orgId: string, projectId: string, id: string, dto: UpdatePresentationDto) {
    const { d, row } = await this.require(userId, orgId, projectId, id);
    if (dto.title !== undefined) {
      const title = dto.title.trim();
      if (!title) throw new BadRequestException('Title is required');
      row.title = title;
    }
    if (dto.slides) row.slides = await this.validateSlides(d, dto.slides);
    return this.view(await this.repo.save(row));
  }

  async remove(userId: string, orgId: string, projectId: string, id: string) {
    const { row } = await this.require(userId, orgId, projectId, id);
    await this.deleteFiles(row);
    await this.repo.delete(row.id);
    return { ok: true };
  }

  /** Render every slide to memory, then write PNGs and the PDF, then record the build in one save. */
  async build(userId: string, orgId: string, projectId: string, id: string) {
    const { d, row } = await this.require(userId, orgId, projectId, id);
    const pages = await this.pageRepo.find({
      where: { designId: d.id, id: In([...new Set(row.slides.map((s) => s.page_id))]) },
    });
    const byId = new Map(pages.map((p) => [p.id, p]));
    const warnings: string[] = [];
    const rendered: (BuiltSlide & { png: Buffer })[] = [];
    // ponytail: up to 60 slides held in memory before writing; move to temp keys if decks grow.
    for (const [i, s] of row.slides.entries()) {
      const page = byId.get(s.page_id);
      const nodes = (page?.doc?.nodes ?? []) as Node[];
      if (!page || !nodes.some((n) => n.id === s.board_id && n.type === 'board')) {
        warnings.push(`Slide ${i + 1} was removed from the design.`);
        continue;
      }
      const shot = await this.render.boardPng(d.id, nodes, s.board_id);
      rendered.push({
        n: rendered.length + 1,
        w: shot.w,
        h: shot.h,
        caption: s.caption,
        page_id: s.page_id,
        board_id: s.board_id,
        source_page_version: page.version,
        png: shot.image,
      });
    }
    const builtAt = new Date();
    const pdf = await this.render.pdfFromHtml(deckHtml(row.title, builtAt, rendered));

    const prefix = DesignPresentationsService.prefix(d.id, row.id);
    for (const s of rendered) await this.storage.putObject(`${prefix}/slide-${s.n}.png`, s.png, 'image/png');
    await this.storage.putObject(`${prefix}/deck.pdf`, pdf, 'application/pdf');
    const old = row.builtSlides?.length ?? 0;
    if (old > rendered.length) {
      const extra = Array.from({ length: old - rendered.length }, (_, k) => `${prefix}/slide-${rendered.length + k + 1}.png`);
      await this.storage.deleteObjects(extra);
    }

    row.builtSlides = rendered.map(({ png: _png, ...rest }) => rest);
    row.builtAt = builtAt;
    await this.repo.save(row);
    return { built_at: builtAt, slide_count: rendered.length, warnings };
  }

  /** The built deck as an outsider may see it: title and per-slide size and caption only. */
  async getBuilt(id: string) {
    const row = await this.repo.findOne({ where: { id } });
    if (!row?.builtSlides) return null;
    return {
      title: row.title,
      slides: row.builtSlides.map(({ n, w, h, caption }) => ({ n, w, h, caption })),
    };
  }

  async slideStream(id: string, n: number): Promise<Readable> {
    const row = await this.repo.findOne({ where: { id } });
    if (!row?.builtSlides || !Number.isInteger(n) || n < 1 || n > row.builtSlides.length) {
      throw new NotFoundException('Slide not found');
    }
    const prefix = DesignPresentationsService.prefix(row.designId, row.id);
    return (await this.storage.getObjectStream(`${prefix}/slide-${n}.png`)).stream;
  }

  async pdfStream(id: string): Promise<Readable> {
    const row = await this.repo.findOne({ where: { id } });
    if (!row?.builtAt) throw new NotFoundException('This presentation has not been built yet');
    const prefix = DesignPresentationsService.prefix(row.designId, row.id);
    return (await this.storage.getObjectStream(`${prefix}/deck.pdf`)).stream;
  }

  /** Member check for the stream routes, which then use the id-only readers above. */
  async requireMember(userId: string, orgId: string, projectId: string, id: string) {
    await this.require(userId, orgId, projectId, id);
  }

  async deleteFiles(row: ProjectDesignPresentation) {
    const prefix = DesignPresentationsService.prefix(row.designId, row.id);
    const keys = [`${prefix}/deck.pdf`, ...(row.builtSlides ?? []).map((s) => `${prefix}/slide-${s.n}.png`)];
    await this.storage.deleteObjects(keys);
  }

  private async require(userId: string, orgId: string, projectId: string, id: string) {
    const d = await this.design.requireDesign(userId, orgId, projectId);
    if (!UUID_RE.test(id)) throw new NotFoundException(NOT_FOUND);
    const row = await this.repo.findOne({ where: { id, designId: d.id } });
    if (!row) throw new NotFoundException(NOT_FOUND);
    return { d, row };
  }

  private async validateSlides(d: ProjectDesign, input: PresentationSlideDto[]): Promise<PresentationSlide[]> {
    const ids = [...new Set(input.map((s) => s.page_id))];
    const pages = ids.length ? await this.pageRepo.find({ where: { designId: d.id, id: In(ids) } }) : [];
    const byId = new Map(pages.map((p) => [p.id, p]));
    return input.map((s, i) => {
      const page = byId.get(s.page_id);
      if (!page) throw new BadRequestException(`Slide ${i + 1}: the page is not in this design.`);
      const boards = topBoards(page);
      const boardId =
        s.board_id ?? defaultBoardId(boards.map((b) => ({ id: b.id as string, w: Number(b.w) || 0 })));
      if (!boardId || !boards.some((b) => b.id === boardId)) {
        throw new BadRequestException(`Slide ${i + 1}: pick a top-level board on that page.`);
      }
      return { page_id: page.id, board_id: boardId, caption: (s.caption ?? '').trim() };
    });
  }

  private async pageVersions(slides: { page_id: string }[]) {
    const ids = [...new Set(slides.map((s) => s.page_id))];
    if (!ids.length) return new Map<string, number>();
    const rows = await this.pageRepo.find({ where: { id: In(ids) }, select: { id: true, version: true } });
    return new Map(rows.map((r) => [r.id, r.version]));
  }

  private async view(row: ProjectDesignPresentation) {
    const ids = [...new Set(row.slides.map((s) => s.page_id))];
    const pages = ids.length ? await this.pageRepo.find({ where: { designId: row.designId, id: In(ids) } }) : [];
    const byId = new Map(pages.map((p) => [p.id, p]));
    const versions = new Map(pages.map((p) => [p.id, p.version]));
    const warnings = row.slides.flatMap((s, i) => {
      const page = byId.get(s.page_id);
      return page && topBoards(page).some((b) => b.id === s.board_id)
        ? []
        : [`Slide ${i + 1} was removed from the design.`];
    });
    return {
      id: row.id,
      title: row.title,
      slides: row.slides,
      built_at: row.builtAt,
      built_slide_count: row.builtSlides?.length ?? 0,
      stale: isStale(row.slides, row.builtSlides, versions),
      warnings,
    };
  }
}
