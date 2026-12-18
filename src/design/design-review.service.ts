import { randomUUID } from 'crypto';
import {
  BadRequestException,
  ConflictException,
  GoneException,
  Injectable,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, Repository } from 'typeorm';
import { DESIGN_MAX_DOC_BYTES } from './design-doc.util';
import { applyDesignOps } from './design-ops.util';
import { ProjectDesignReviewSession } from './design-review-session.entity';
import { ProjectDesignReview } from './design-review.entity';
import {
  after,
  appendOnce,
  clampWait,
  EVENTS_KEEP,
  hashPairCode,
  newPairCode,
  PAIR_CODE_TTL_MS,
  proposalPageId,
  REVIEW_CONTEXT_MAX_BYTES,
  REVIEW_STATE_MAX_BYTES,
  type ReviewEventItem,
  type ReviewProposalItem,
  type ReviewRequestItem,
} from './design-review.util';
import { DesignService } from './design.service';
import {
  DesignReviewOutcomeDto,
  DesignReviewStatusDto,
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

/** Fields cleared whenever a pairing ends or a new invitation replaces it. */
const ENDED = {
  sessionId: null,
  agentName: null,
  pairedAt: null,
  requests: [] as never[],
  agentState: null,
  agentMessage: null,
  agentMessageAt: null,
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Private Design review sessions (#arc-1025, #arc-1061, BR-DESIGN-13). Every call is scoped to the
 * caller's own rows and rechecks project membership. The agent connection is one row per design and
 * person; review state and proposals stay one row per page and person. Nothing here writes a page
 * doc: proposals are only validated against a copy, and the designer commits them through the
 * normal save.
 */
@Injectable()
export class DesignReviewService {
  constructor(
    @InjectRepository(ProjectDesignReview)
    private readonly repo: Repository<ProjectDesignReview>,
    @InjectRepository(ProjectDesignReviewSession)
    private readonly sessions: Repository<ProjectDesignReviewSession>,
    private readonly dataSource: DataSource,
    private readonly design: DesignService,
  ) {}

  private pairingOut(row: ProjectDesignReviewSession | null) {
    const agent = {
      agent_state: row?.sessionId ? row.agentState : null,
      agent_message: row?.sessionId ? row.agentMessage : null,
      agent_message_at:
        row?.sessionId && row.agentMessageAt
          ? row.agentMessageAt.toISOString()
          : null,
    };
    if (row?.sessionId) {
      return {
        status: 'paired' as const,
        agent_name: row.agentName,
        expires_at: null,
        pending: after(row.requests, row.agentCursor).length,
        ...agent,
      };
    }
    if (
      row?.pairCodeHash &&
      row.pairExpiresAt &&
      row.pairExpiresAt.getTime() > Date.now()
    ) {
      return {
        status: 'invited' as const,
        agent_name: null,
        expires_at: row.pairExpiresAt.toISOString(),
        pending: 0,
        ...agent,
      };
    }
    return {
      status: 'none' as const,
      agent_name: null,
      expires_at: null,
      pending: 0,
      ...agent,
    };
  }

  private async pageFor(
    userId: string,
    orgId: string,
    projectId: string,
    pageId: string,
  ) {
    const design = await this.design.requireDesign(userId, orgId, projectId);
    const page = await this.design.requirePage(design, pageId);
    return { design, page };
  }

  /** Locks (or creates) the caller's review row for a page. */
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

  /** Locks (or creates) the caller's design-wide agent connection row. */
  private async lockSession(
    manager: EntityManager,
    designId: string,
    userId: string,
  ) {
    const row = await manager.findOne(ProjectDesignReviewSession, {
      where: { designId, userId },
      lock: { mode: 'pessimistic_write' },
    });
    if (row) return row;
    await manager
      .createQueryBuilder()
      .insert()
      .into(ProjectDesignReviewSession)
      .values({ designId, userId })
      .orIgnore()
      .execute();
    return manager.findOneOrFail(ProjectDesignReviewSession, {
      where: { designId, userId },
      lock: { mode: 'pessimistic_write' },
    });
  }

  async get(userId: string, orgId: string, projectId: string, pageId: string) {
    const { design } = await this.pageFor(userId, orgId, projectId, pageId);
    const [row, session] = await Promise.all([
      this.repo.findOne({ where: { pageId, userId } }),
      this.sessions.findOne({ where: { designId: design.id, userId } }),
    ]);
    return {
      revision: row?.revision ?? 0,
      state: row?.state ?? null,
      pairing: this.pairingOut(session),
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

  /** Single-use, 10-minute code for the whole design. Issuing one ends any current pairing, its undelivered requests and outcomes. */
  async invite(userId: string, orgId: string, projectId: string) {
    const design = await this.design.requireDesign(userId, orgId, projectId);
    const code = newPairCode();
    const expires = new Date(Date.now() + PAIR_CODE_TTL_MS);
    await this.dataSource.transaction(async (manager) => {
      const row = await this.lockSession(manager, design.id, userId);
      Object.assign(row, ENDED, {
        pairCodeHash: hashPairCode(code),
        pairExpiresAt: expires,
        events: [],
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
    const { design } = await this.pageFor(userId, orgId, projectId, pageId);
    if (
      Buffer.byteLength(JSON.stringify(dto.context)) > REVIEW_CONTEXT_MAX_BYTES
    ) {
      throw new BadRequestException(
        'This request is too large. Pin fewer layers.',
      );
    }
    return this.dataSource.transaction(async (manager) => {
      const row = await this.lockSession(manager, design.id, userId);
      if (!row.sessionId)
        throw new ConflictException('Connect an agent first.');
      const r = appendOnce<ReviewRequestItem>(
        row.requests,
        row.seq,
        (i) => i.request_id === dto.request_id,
        (seq) => ({
          seq,
          request_id: dto.request_id,
          page_id: pageId,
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

  /** Accept or Reject of an agent proposal; delivered to the agent as an event. Repeats are stored once. */
  async sendOutcome(
    userId: string,
    orgId: string,
    projectId: string,
    pageId: string,
    dto: DesignReviewOutcomeDto,
  ) {
    const { design } = await this.pageFor(userId, orgId, projectId, pageId);
    return this.dataSource.transaction(async (manager) => {
      const row = await this.lockSession(manager, design.id, userId);
      const r = appendOnce<ReviewEventItem>(
        row.events,
        row.seq,
        (e) => e.proposal_id === dto.proposal_id && e.kind === dto.kind,
        (seq) => ({
          seq,
          kind: dto.kind,
          proposal_id: dto.proposal_id,
          page_id: pageId,
          created_at: new Date().toISOString(),
        }),
        EVENTS_KEEP,
      );
      if (!r.duplicate) {
        row.events = r.items;
        row.seq = r.seq;
        await manager.save(row);
      }
      return { seq: r.item.seq, duplicate: r.duplicate };
    });
  }

  /** Designer side: invalidates the session, its invitation and undelivered requests. Received proposals stay. */
  async disconnect(userId: string, orgId: string, projectId: string) {
    const design = await this.design.requireDesign(userId, orgId, projectId);
    await this.sessions.update(
      { designId: design.id, userId },
      { ...ENDED, pairCodeHash: null, pairExpiresAt: null },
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
      const row = await manager.findOne(ProjectDesignReviewSession, {
        where: {
          pairCodeHash: hashPairCode(dto.code),
          userId,
          designId: design.id,
        },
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
        design_id: design.id,
        design_title: design.title,
      };
    });
  }

  private async sessionRow(
    manager: EntityManager | null,
    userId: string,
    designId: string,
    sessionId: string,
  ) {
    if (!UUID_RE.test(sessionId)) throw new GoneException(DISCONNECTED);
    const where = { sessionId, userId, designId };
    const row = manager
      ? await manager.findOne(ProjectDesignReviewSession, {
          where,
          lock: { mode: 'pessimistic_write' },
        })
      : await this.sessions.findOne({ where });
    if (!row) throw new GoneException(DISCONNECTED);
    return row;
  }

  /**
   * Requests and outcome events newer than `after` across every page. With `wait` > 0 and nothing
   * new, holds the call until something arrives or `wait` seconds pass.
   */
  async pull(
    userId: string,
    orgId: string,
    projectId: string,
    sessionId: string,
    afterSeq: number,
    waitRaw: unknown,
  ) {
    const design = await this.design.requireDesign(userId, orgId, projectId);
    const since = Number.isFinite(afterSeq) ? afterSeq : 0;
    const deadline = Date.now() + clampWait(waitRaw) * 1000;
    // ponytail: 1s DB poll per waiting agent; fine for a handful of agents. Upgrade path: Postgres LISTEN/NOTIFY on session id.
    for (;;) {
      const peek = await this.sessionRow(null, userId, design.id, sessionId);
      if (peek.seq > since || Date.now() >= deadline) break;
      await sleep(Math.min(1000, Math.max(deadline - Date.now(), 0)));
    }
    const { requests, events } = await this.dataSource.transaction(
      async (manager) => {
        const row = await this.sessionRow(
          manager,
          userId,
          design.id,
          sessionId,
        );
        const out = {
          requests: after(row.requests, since),
          events: after(row.events ?? [], since),
        };
        const top = out.requests.reduce(
          (m, r) => Math.max(m, r.seq),
          row.agentCursor,
        );
        if (top !== row.agentCursor) {
          row.agentCursor = top;
          await manager.save(row);
        }
        return out;
      },
    );
    const pageIds = [...new Set(requests.map((r) => r.page_id))];
    const pages = pageIds.length
      ? await this.dataSource.getRepository(ProjectDesignPage).find({
          where: { id: In(pageIds), designId: design.id },
          select: { id: true, name: true, version: true },
        })
      : [];
    const byId = new Map(pages.map((p) => [p.id, p]));
    const cursor = [...requests, ...events].reduce(
      (m, i) => Math.max(m, i.seq),
      since,
    );
    return {
      requests: requests.map((r) => ({
        seq: r.seq,
        request_id: r.request_id,
        page_id: r.page_id,
        page_name: byId.get(r.page_id)?.name ?? null,
        page_version: byId.get(r.page_id)?.version ?? null,
        context: r.context,
        created_at: r.created_at,
      })),
      events,
      cursor,
    };
  }

  /**
   * Validates ops against a copy of the target page; never writes it. The page is `page_id`, else
   * the page of `request_id`. A stale base version is a 409, a repeated proposal_id returns the first
   * delivery, and a disconnected session is 410.
   */
  async propose(
    userId: string,
    orgId: string,
    projectId: string,
    sessionId: string,
    dto: ProposeDesignReviewDto,
  ) {
    const design = await this.design.requireDesign(userId, orgId, projectId);
    const session = await this.sessionRow(null, userId, design.id, sessionId);
    if (
      dto.request_id &&
      !session.requests.some((r) => r.request_id === dto.request_id)
    ) {
      throw new BadRequestException('Unknown request_id. Pull requests again.');
    }
    const pageId = proposalPageId(
      dto.page_id,
      dto.request_id,
      session.requests,
    );
    if (!pageId)
      throw new BadRequestException('Say which page this proposal is for.');
    const page = await this.design.requirePage(design, pageId);
    return this.dataSource.transaction(async (manager) => {
      const row = await this.lockRow(manager, page.id, userId);
      const proposalId = dto.proposal_id ?? randomUUID();
      const dup = row.proposals.find((p) => p.proposal_id === proposalId);
      if (dup)
        return { proposal_id: proposalId, seq: dup.seq, duplicate: true };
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
          agent: session.agentName,
          base_version: dto.base_version,
          ops: dto.ops,
          created_at: new Date().toISOString(),
        }),
      );
      row.proposals = r.items;
      row.seq = r.seq;
      await manager.save(row);
      return {
        proposal_id: proposalId,
        page_id: page.id,
        seq: r.item.seq,
        duplicate: false,
      };
    });
  }

  /** The agent's own status line, shown to the designer on the next review poll. */
  async setStatus(
    userId: string,
    orgId: string,
    projectId: string,
    sessionId: string,
    dto: DesignReviewStatusDto,
  ) {
    const design = await this.design.requireDesign(userId, orgId, projectId);
    const row = await this.sessionRow(null, userId, design.id, sessionId);
    const message = dto.message?.trim() || null;
    await this.sessions.update(
      { id: row.id },
      {
        agentState: dto.state,
        agentMessage: message,
        agentMessageAt: new Date(),
      },
    );
    return { ok: true };
  }

  async agentDisconnect(
    userId: string,
    orgId: string,
    projectId: string,
    sessionId: string,
  ) {
    const design = await this.design.requireDesign(userId, orgId, projectId);
    const row = await this.sessionRow(null, userId, design.id, sessionId);
    await this.sessions.update({ id: row.id }, ENDED);
  }
}
