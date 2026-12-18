import { randomUUID } from 'crypto';
import {
  BadRequestException,
  ConflictException,
  GoneException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { DESIGN_MAX_DOC_BYTES } from './design-doc.util';
import { applyDesignOps } from './design-ops.util';
import { ProjectDesignReview } from './design-review.entity';
import {
  after,
  appendOnce,
  hashPairCode,
  newPairCode,
  PAIR_CODE_TTL_MS,
  REVIEW_CONTEXT_MAX_BYTES,
  REVIEW_STATE_MAX_BYTES,
  type ReviewProposalItem,
  type ReviewRequestItem,
} from './design-review.util';
import { DesignService } from './design.service';
import {
  PairDesignReviewDto,
  ProposeDesignReviewDto,
  SaveDesignReviewDto,
  SendDesignReviewRequestDto,
} from './dto/design-review.dto';
import { ProjectDesignPage } from './project-design-page.entity';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DISCONNECTED =
  'This review session was disconnected. Ask the designer for a new code.';

/**
 * Private Design review sessions (#arc-1025, BR-DESIGN-13). Every call is scoped to the caller's
 * own row and rechecks project membership. Nothing here writes a page doc: proposals are only
 * validated against a copy, and the designer commits them through the normal save.
 */
@Injectable()
export class DesignReviewService {
  constructor(
    @InjectRepository(ProjectDesignReview)
    private readonly repo: Repository<ProjectDesignReview>,
    private readonly dataSource: DataSource,
    private readonly design: DesignService,
  ) {}

  private pairingOut(row: ProjectDesignReview | null) {
    const now = Date.now();
    if (row?.sessionId) {
      return {
        status: 'paired' as const,
        agent_name: row.agentName,
        expires_at: null,
        pending: after(row.requests, row.agentCursor).length,
      };
    }
    if (
      row?.pairCodeHash &&
      row.pairExpiresAt &&
      row.pairExpiresAt.getTime() > now
    ) {
      return {
        status: 'invited' as const,
        agent_name: null,
        expires_at: row.pairExpiresAt.toISOString(),
        pending: 0,
      };
    }
    return {
      status: 'none' as const,
      agent_name: null,
      expires_at: null,
      pending: 0,
    };
  }

  private async pageFor(
    userId: string,
    orgId: string,
    projectId: string,
    pageId: string,
  ) {
    const design = await this.design.requireDesign(userId, orgId, projectId);
    return this.design.requirePage(design, pageId);
  }

  /** Locks (or creates) the caller's row for a page. */
  private async lockRow(
    manager: EntityManager,
    pageId: string,
    userId: string,
  ) {
    const row = await manager.findOne(ProjectDesignReview, {
      where: { pageId, userId },
      lock: { mode: 'pessimistic_write' },
    });
    if (row) return row;
    await manager
      .createQueryBuilder()
      .insert()
      .into(ProjectDesignReview)
      .values({ pageId, userId, state: {}, revision: 0 })
      .orIgnore()
      .execute();
    return manager.findOneOrFail(ProjectDesignReview, {
      where: { pageId, userId },
      lock: { mode: 'pessimistic_write' },
    });
  }

  async get(userId: string, orgId: string, projectId: string, pageId: string) {
    await this.pageFor(userId, orgId, projectId, pageId);
    const row = await this.repo.findOne({ where: { pageId, userId } });
    return {
      revision: row?.revision ?? 0,
      state: row?.state ?? null,
      pairing: this.pairingOut(row),
      proposals: row?.proposals ?? [],
    };
  }

  async save(
    userId: string,
    orgId: string,
    projectId: string,
    pageId: string,
    dto: SaveDesignReviewDto,
  ) {
    await this.pageFor(userId, orgId, projectId, pageId);
    if (Buffer.byteLength(JSON.stringify(dto.state)) > REVIEW_STATE_MAX_BYTES) {
      throw new BadRequestException(
        'This review is too large to save (2 MB max). Reject or accept some proposals.',
      );
    }
    return this.dataSource.transaction(async (manager) => {
      const row = await this.lockRow(manager, pageId, userId);
      if (row.revision !== dto.base_revision) {
        throw new ConflictException({
          message: 'This review changed in another tab.',
          current_revision: row.revision,
        });
      }
      row.state = dto.state;
      row.revision += 1;
      await manager.save(row);
      return { revision: row.revision };
    });
  }

  /** Single-use, 10-minute code. Issuing one ends any current pairing and its undelivered requests. */
  async invite(
    userId: string,
    orgId: string,
    projectId: string,
    pageId: string,
  ) {
    await this.pageFor(userId, orgId, projectId, pageId);
    const code = newPairCode();
    const expires = new Date(Date.now() + PAIR_CODE_TTL_MS);
    await this.dataSource.transaction(async (manager) => {
      const row = await this.lockRow(manager, pageId, userId);
      Object.assign(row, {
        pairCodeHash: hashPairCode(code),
        pairExpiresAt: expires,
        sessionId: null,
        agentName: null,
        pairedAt: null,
        requests: [],
        agentCursor: row.seq,
      });
      await manager.save(row);
    });
    return { code, expires_at: expires.toISOString() };
  }

  async sendRequest(
    userId: string,
    orgId: string,
    projectId: string,
    pageId: string,
    dto: SendDesignReviewRequestDto,
  ) {
    await this.pageFor(userId, orgId, projectId, pageId);
    if (
      Buffer.byteLength(JSON.stringify(dto.context)) > REVIEW_CONTEXT_MAX_BYTES
    ) {
      throw new BadRequestException(
        'This request is too large. Pin fewer layers.',
      );
    }
    return this.dataSource.transaction(async (manager) => {
      const row = await this.lockRow(manager, pageId, userId);
      if (!row.sessionId)
        throw new ConflictException('Connect an agent first.');
      const r = appendOnce<ReviewRequestItem>(
        row.requests,
        row.seq,
        (i) => i.request_id === dto.request_id,
        (seq) => ({
          seq,
          request_id: dto.request_id,
          context: dto.context,
          created_at: new Date().toISOString(),
        }),
      );
      if (!r.duplicate) {
        row.requests = r.items;
        row.seq = r.seq;
        await manager.save(row);
      }
      return { seq: r.item.seq, duplicate: r.duplicate };
    });
  }

  /** Designer side: invalidates the session, its invitation and undelivered requests. Received proposals stay. */
  async disconnect(
    userId: string,
    orgId: string,
    projectId: string,
    pageId: string,
  ) {
    await this.pageFor(userId, orgId, projectId, pageId);
    await this.repo.update(
      { pageId, userId },
      {
        sessionId: null,
        agentName: null,
        pairedAt: null,
        pairCodeHash: null,
        pairExpiresAt: null,
        requests: [],
      },
    );
  }

  // -------------------------------------------------------------------------------------------
  // Agent side (same caller identity as the designer; the code proves the designer's consent)

  async pair(
    userId: string,
    orgId: string,
    projectId: string,
    dto: PairDesignReviewDto,
  ) {
    const design = await this.design.requireDesign(userId, orgId, projectId);
    return this.dataSource.transaction(async (manager) => {
      const row = await manager.findOne(ProjectDesignReview, {
        where: { pairCodeHash: hashPairCode(dto.code), userId },
        lock: { mode: 'pessimistic_write' },
      });
      if (
        !row ||
        !row.pairExpiresAt ||
        row.pairExpiresAt.getTime() <= Date.now()
      ) {
        throw new GoneException(
          'This code is invalid or expired. Ask the designer for a new one.',
        );
      }
      const page = await manager.findOne(ProjectDesignPage, {
        where: { id: row.pageId, designId: design.id },
      });
      if (!page) throw new NotFoundException('Page not found');
      Object.assign(row, {
        pairCodeHash: null,
        pairExpiresAt: null,
        sessionId: randomUUID(),
        agentName: dto.agent_name.trim(),
        pairedAt: new Date(),
        agentCursor: row.seq,
      });
      await manager.save(row);
      return {
        session_id: row.sessionId,
        page_id: page.id,
        page_name: page.name,
        page_version: page.version,
      };
    });
  }

  private async sessionRow(
    manager: EntityManager | null,
    userId: string,
    sessionId: string,
  ) {
    if (!UUID_RE.test(sessionId)) throw new GoneException(DISCONNECTED);
    const where = { sessionId, userId };
    const row = manager
      ? await manager.findOne(ProjectDesignReview, {
          where,
          lock: { mode: 'pessimistic_write' },
        })
      : await this.repo.findOne({ where });
    if (!row) throw new GoneException(DISCONNECTED);
    return row;
  }

  async pull(
    userId: string,
    orgId: string,
    projectId: string,
    sessionId: string,
    afterSeq: number,
  ) {
    const design = await this.design.requireDesign(userId, orgId, projectId);
    return this.dataSource.transaction(async (manager) => {
      const row = await this.sessionRow(manager, userId, sessionId);
      const page = await this.design.requirePage(design, row.pageId);
      const requests = after(
        row.requests,
        Number.isFinite(afterSeq) ? afterSeq : 0,
      );
      const top = requests.reduce(
        (m, r) => Math.max(m, r.seq),
        row.agentCursor,
      );
      if (top !== row.agentCursor) {
        row.agentCursor = top;
        await manager.save(row);
      }
      return { page_id: page.id, page_version: page.version, requests };
    });
  }

  /**
   * Validates ops against a copy of the current page; never writes it. A stale base version is a 409,
   * a repeated proposal_id returns the first delivery, and a disconnected session is 410.
   */
  async propose(
    userId: string,
    orgId: string,
    projectId: string,
    sessionId: string,
    dto: ProposeDesignReviewDto,
  ) {
    const design = await this.design.requireDesign(userId, orgId, projectId);
    return this.dataSource.transaction(async (manager) => {
      const row = await this.sessionRow(manager, userId, sessionId);
      const proposalId = dto.proposal_id ?? randomUUID();
      const dup = row.proposals.find((p) => p.proposal_id === proposalId);
      if (dup)
        return { proposal_id: proposalId, seq: dup.seq, duplicate: true };
      if (
        dto.request_id &&
        !row.requests.some((r) => r.request_id === dto.request_id)
      ) {
        throw new BadRequestException(
          'Unknown request_id. Pull requests again.',
        );
      }
      const page = await this.design.requirePage(design, row.pageId);
      if (page.version !== dto.base_version) {
        throw new ConflictException({
          message:
            'The page changed since this request. Pull it again and rebase your proposal.',
          current_version: page.version,
        });
      }
      const result = applyDesignOps(
        page.doc as { schema: number; nodes: Record<string, unknown>[] },
        dto.ops,
        randomUUID,
        { copyOverrides: true },
      );
      if ('error' in result) throw new BadRequestException(result.error);
      if (
        Buffer.byteLength(JSON.stringify(result.doc)) > DESIGN_MAX_DOC_BYTES
      ) {
        throw new BadRequestException(
          'This proposal makes the page too large (5 MB max).',
        );
      }
      const r = appendOnce<ReviewProposalItem>(
        row.proposals,
        row.seq,
        () => false,
        (seq) => ({
          seq,
          proposal_id: proposalId,
          request_id: dto.request_id ?? null,
          label: dto.label.trim(),
          agent: row.agentName,
          base_version: dto.base_version,
          ops: dto.ops,
          created_at: new Date().toISOString(),
        }),
      );
      row.proposals = r.items;
      row.seq = r.seq;
      await manager.save(row);
      return { proposal_id: proposalId, seq: r.item.seq, duplicate: false };
    });
  }

  async agentDisconnect(
    userId: string,
    orgId: string,
    projectId: string,
    sessionId: string,
  ) {
    await this.design.requireDesign(userId, orgId, projectId);
    const row = await this.sessionRow(null, userId, sessionId);
    await this.repo.update(
      { id: row.id },
      { sessionId: null, agentName: null, pairedAt: null, requests: [] },
    );
  }
}
