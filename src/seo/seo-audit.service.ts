import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { APP_ERRORS, appError } from '../errors/app-errors';
import { ProjectSeoAuditPage } from './project-seo-audit-page.entity';
import { ProjectSeoAuditRun } from './project-seo-audit-run.entity';
import { ProjectSeoLighthouseRun } from './project-seo-lighthouse-run.entity';
import { ProjectSeoSite } from './project-seo-site.entity';
import { SeoCrawlError, SeoCrawlService } from './seo-crawl.service';
import { homepageUrl } from './seo-host.util';
import { SeoLighthouseService } from './seo-lighthouse.service';
import { evaluateSeoRules, type SeoFinding } from './seo-rules';
import { SeoSettingsService } from './seo-settings.service';
import { probeSite, type SeoSiteProbe } from './seo-site-probe';

export type SeoAuditView = {
  id: string;
  siteId: string;
  status: string;
  errorCode: string | null;
  errorMessage: string | null;
  startedAt: Date | null;
  finishedAt: Date | null;
  robotsTxt: string | null;
  sitemapUrls: string[];
  siteProbe: SeoSiteProbe | null;
  createdAt: Date;
  pages: ProjectSeoAuditPage[];
  lighthouse: ProjectSeoLighthouseRun | null;
  findings: SeoFinding[];
};

@Injectable()
export class SeoAuditService implements OnModuleInit {
  private readonly logger = new Logger(SeoAuditService.name);
  private readonly busySites = new Set<string>();

  constructor(
    @InjectRepository(ProjectSeoAuditRun)
    private readonly runsRepository: Repository<ProjectSeoAuditRun>,
    @InjectRepository(ProjectSeoAuditPage)
    private readonly pagesRepository: Repository<ProjectSeoAuditPage>,
    @InjectRepository(ProjectSeoLighthouseRun)
    private readonly lighthouseRepository: Repository<ProjectSeoLighthouseRun>,
    private readonly crawlService: SeoCrawlService,
    private readonly lighthouseService: SeoLighthouseService,
    private readonly settingsService: SeoSettingsService,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.runsRepository.update(
      { status: 'running' },
      {
        status: 'failed',
        errorMessage: 'Interrupted by server restart',
        finishedAt: new Date(),
      },
    );
  }

  enqueue(site: ProjectSeoSite): Promise<{ id: string; status: string }> {
    if (this.busySites.has(site.id)) {
      throw appError('SEO_AUDIT_BUSY');
    }
    this.busySites.add(site.id);
    return this.startRun(site).catch((error) => {
      this.busySites.delete(site.id);
      throw error;
    });
  }

  async getRun(siteId: string, runId: string): Promise<SeoAuditView> {
    const run = await this.runsRepository.findOne({
      where: { id: runId, siteId },
    });
    if (!run) throw appError('SEO_AUDIT_NOT_FOUND');
    const pages = await this.pagesRepository.find({
      where: { runId: run.id },
      order: { createdAt: 'ASC' },
    });
    const lighthouse =
      (await this.lighthouseRepository.findOne({
        where: { runId: run.id },
      })) ?? null;
    return this.toView(run, pages, lighthouse);
  }

  async getLatest(siteId: string): Promise<SeoAuditView> {
    const run = await this.runsRepository.findOne({
      where: { siteId },
      order: { createdAt: 'DESC' },
    });
    if (!run) throw appError('SEO_AUDIT_NOT_FOUND');
    return this.getRun(siteId, run.id);
  }

  private async startRun(
    site: ProjectSeoSite,
  ): Promise<{ id: string; status: string }> {
    const run = await this.runsRepository.save(
      this.runsRepository.create({
        siteId: site.id,
        status: 'queued',
        errorCode: null,
        errorMessage: null,
        startedAt: null,
        finishedAt: null,
        robotsTxt: null,
        sitemapUrls: [],
        siteProbe: null,
      }),
    );
    void this.processRun(site, run.id).finally(() => {
      this.busySites.delete(site.id);
    });
    return { id: run.id, status: run.status };
  }

  private async processRun(site: ProjectSeoSite, runId: string): Promise<void> {
    const run = await this.runsRepository.findOne({ where: { id: runId } });
    if (!run) return;
    run.status = 'running';
    run.startedAt = new Date();
    await this.runsRepository.save(run);

    try {
      const maxPages = await this.settingsService.getMaxPagesPerAudit();
      const crawl = await this.crawlService.crawlSite(site.hostname, maxPages);
      run.robotsTxt = crawl.robotsTxt;
      run.sitemapUrls = crawl.sitemapUrls;
      run.siteProbe = await probeSite(site.hostname).catch((error: unknown) => {
        this.logger.warn(
          `SEO site probe ${run.id} failed: ${String(error)}`,
        );
        return null;
      });
      if (crawl.pages.length) {
        await this.pagesRepository.save(
          crawl.pages.map((page) =>
            this.pagesRepository.create({
              runId: run.id,
              ...page,
            }),
          ),
        );
      }

      const lighthouse = await this.lighthouseService.runHomepage(
        homepageUrl(site.hostname),
      );
      await this.lighthouseRepository.save(
        this.lighthouseRepository.create({
          runId: run.id,
          url: lighthouse.url,
          lcp: lighthouse.lcp,
          cls: lighthouse.cls,
          inp: lighthouse.inp,
          categories: lighthouse.categories,
          keyAudits: lighthouse.keyAudits,
          errorCode: lighthouse.errorCode,
        }),
      );

      run.status = 'complete';
      run.finishedAt = new Date();
      await this.runsRepository.save(run);
    } catch (error) {
      const mapped = this.mapError(error);
      run.status = 'failed';
      run.errorCode = mapped.code;
      run.errorMessage = mapped.message;
      run.finishedAt = new Date();
      await this.runsRepository.save(run);
      this.logger.warn(`SEO audit ${run.id} failed: ${mapped.code}`);
    }
  }

  private mapError(error: unknown): { code: string; message: string } {
    if (error instanceof SeoCrawlError) {
      const def = APP_ERRORS[error.code];
      return { code: def.code, message: def.message };
    }
    const def = APP_ERRORS.SEO_CRAWL_FAILED;
    return { code: def.code, message: def.message };
  }

  private toView(
    run: ProjectSeoAuditRun,
    pages: ProjectSeoAuditPage[],
    lighthouse: ProjectSeoLighthouseRun | null,
  ): SeoAuditView {
    return {
      id: run.id,
      siteId: run.siteId,
      status: run.status,
      errorCode: run.errorCode,
      errorMessage: run.errorMessage,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      robotsTxt: run.robotsTxt,
      sitemapUrls: run.sitemapUrls,
      siteProbe: run.siteProbe,
      createdAt: run.createdAt,
      pages,
      lighthouse,
      findings:
        run.status === 'complete'
          ? evaluateSeoRules({
              pages,
              sitemapUrls: run.sitemapUrls,
              robotsTxt: run.robotsTxt,
              siteProbe: run.siteProbe,
              lighthouse,
            })
          : [],
    };
  }
}
