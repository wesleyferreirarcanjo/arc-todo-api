import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import * as bcrypt from 'bcrypt';
import { randomBytes } from 'node:crypto';
import type { Readable } from 'node:stream';
import { Repository } from 'typeorm';
import {
  ACCESS_TTL,
  DEFAULT_EXPIRY_DAYS,
  LOCK_ATTEMPTS,
  LOCK_MS,
  LOCKED,
  MAX_EXPIRY_DAYS,
  NOT_AVAILABLE,
  WRONG_PASSWORD,
  generatePassword,
  hashToken,
  linkState,
  looksLikeToken,
  normalizePassword,
} from './design-presentation-link.util';
import { ProjectDesignPresentationLink } from './design-presentation-link.entity';
import { DesignPresentationsService } from './design-presentations.service';
import { CreatePresentationLinkDto } from './dto/presentation.dto';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Compared against when the link is missing, so a miss costs the same bcrypt time as a hit. */
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10);

const notAvailable = () => new NotFoundException(NOT_AVAILABLE);

/**
 * Outside links to a built presentation (#arc-1069). Members manage links; anonymous viewers
 * unlock with the password and get a 2-hour access token that is re-checked against the row on every read.
 * ponytail: lockout is per link, stored in the row; there is no per-IP limiter because the API has none.
 * If abuse appears, add a throttler in front of /public/.
 */
@Injectable()
export class DesignPresentationLinksService {
  private readonly jwt: JwtService;
  /** Overridable clock for tests. */
  now = () => new Date();

  constructor(
    @InjectRepository(ProjectDesignPresentationLink)
    private readonly repo: Repository<ProjectDesignPresentationLink>,
    private readonly presentations: DesignPresentationsService,
    config: ConfigService,
  ) {
    this.jwt = new JwtService({ secret: config.get<string>('JWT_SECRET', 'change-me') });
  }

  async list(userId: string, orgId: string, projectId: string, presentationId: string) {
    await this.presentations.requireMember(userId, orgId, projectId, presentationId);
    const rows = await this.repo.find({ where: { presentationId }, order: { createdAt: 'DESC' } });
    const now = this.now();
    return rows.map((r) => ({
      id: r.id,
      state: linkState(r, now),
      expires_at: r.expiresAt,
      allow_pdf: r.allowPdf,
      view_count: r.viewCount,
      last_viewed_at: r.lastViewedAt,
      created_at: r.createdAt,
    }));
  }

  /** The only response that ever carries the token and the password. */
  async create(
    userId: string,
    orgId: string,
    projectId: string,
    presentationId: string,
    dto: CreatePresentationLinkDto,
  ) {
    await this.presentations.requireMember(userId, orgId, projectId, presentationId);
    const days = dto.expires_in_days ?? DEFAULT_EXPIRY_DAYS;
    if (!Number.isInteger(days) || days < 1 || days > MAX_EXPIRY_DAYS) {
      throw new BadRequestException(`A link expires in 1 to ${MAX_EXPIRY_DAYS} days.`);
    }
    const token = randomBytes(32).toString('base64url');
    const password = generatePassword();
    const expiresAt = new Date(this.now().getTime() + days * 24 * 60 * 60 * 1000);
    const row = await this.repo.save(
      this.repo.create({
        presentationId,
        tokenHash: hashToken(token),
        passwordHash: await bcrypt.hash(normalizePassword(password), 10),
        expiresAt,
        allowPdf: dto.allow_pdf ?? false,
        createdBy: userId,
      }),
    );
    return { id: row.id, token, password, expires_at: expiresAt };
  }

  /** Revoking keeps the row so the member still sees it as revoked. */
  async revoke(userId: string, orgId: string, projectId: string, presentationId: string, linkId: string) {
    await this.presentations.requireMember(userId, orgId, projectId, presentationId);
    const row = UUID_RE.test(linkId) ? await this.repo.findOne({ where: { id: linkId, presentationId } }) : null;
    if (!row) throw new NotFoundException('Link not found');
    if (!row.revokedAt) await this.repo.update(row.id, { revokedAt: this.now() });
  }

  async unlock(token: string, password: string) {
    const link = looksLikeToken(token) ? await this.repo.findOne({ where: { tokenHash: hashToken(token) } }) : null;
    // Always one bcrypt compare so timing does not reveal whether the link exists.
    const ok = await bcrypt.compare(normalizePassword(password ?? ''), link?.passwordHash ?? DUMMY_HASH);
    const now = this.now();
    const state = link ? linkState(link, now) : 'revoked';
    if (!link || state === 'revoked' || state === 'expired') throw notAvailable();
    if (state === 'locked') throw new HttpException(LOCKED, HttpStatus.TOO_MANY_REQUESTS);
    const built = await this.presentations.getBuilt(link.presentationId);
    if (!built) throw notAvailable();

    if (!ok) {
      await this.repo.increment({ id: link.id }, 'failedAttempts', 1);
      const fresh = await this.repo.findOne({ where: { id: link.id } });
      if ((fresh?.failedAttempts ?? 0) >= LOCK_ATTEMPTS) {
        await this.repo.update(link.id, { failedAttempts: 0, lockedUntil: new Date(now.getTime() + LOCK_MS) });
      }
      throw new UnauthorizedException(WRONG_PASSWORD);
    }

    await this.repo.increment({ id: link.id }, 'viewCount', 1);
    await this.repo.update(link.id, { failedAttempts: 0, lastViewedAt: now });
    return {
      access: this.jwt.sign({ typ: 'presentation', link: link.id }, { expiresIn: ACCESS_TTL }),
      title: built.title,
      slide_count: built.slides.length,
      allow_pdf: link.allowPdf,
      expires_at: link.expiresAt,
    };
  }

  /**
   * Guard check for every anonymous read: a valid presentation access token for this very link,
   * and the row still neither revoked nor expired. A lockout does not cut a viewer already in.
   */
  async requireAccess(token: string, authorization: string | undefined): Promise<ProjectDesignPresentationLink> {
    const bearer = authorization?.startsWith('Bearer ') ? authorization.slice(7) : '';
    let claims: { typ?: unknown; link?: unknown } | null = null;
    try {
      claims = bearer ? this.jwt.verify(bearer) : null;
    } catch {
      claims = null;
    }
    if (!claims || claims.typ !== 'presentation' || typeof claims.link !== 'string') {
      throw new UnauthorizedException('Enter the password to open this presentation.');
    }
    const link = looksLikeToken(token) ? await this.repo.findOne({ where: { tokenHash: hashToken(token) } }) : null;
    if (!link || link.id !== claims.link) throw notAvailable();
    const state = linkState(link, this.now());
    if (state === 'revoked' || state === 'expired') throw notAvailable();
    return link;
  }

  /** Only n, w, h and caption per slide: never page or board ids. */
  async slides(link: ProjectDesignPresentationLink) {
    const built = await this.presentations.getBuilt(link.presentationId);
    if (!built) throw notAvailable();
    return built.slides.map(({ n, w, h, caption }) => ({ n, w, h, caption }));
  }

  slideStream(link: ProjectDesignPresentationLink, n: number): Promise<Readable> {
    return this.presentations.slideStream(link.presentationId, n);
  }

  async pdfStream(link: ProjectDesignPresentationLink): Promise<Readable> {
    if (!link.allowPdf) throw notAvailable();
    return this.presentations.pdfStream(link.presentationId);
  }
}
