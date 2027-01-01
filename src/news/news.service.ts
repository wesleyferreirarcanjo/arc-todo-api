import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { isISO8601 } from 'class-validator';
import { DataSource } from 'typeorm';
import { formatTaskDisplayId } from '../common/utils/acronym.util';
import { appError } from '../errors/app-errors';
import { goalAddress } from '../goals/goal-address.util';
import { canReadProject, ProjectAccessService } from '../projects/project-access.service';
import { PushService } from '../push/push.service';
import { CreateNoticeDto, ListNewsDto, UpdateNewsDto } from './dto/news.dto';
import type { NewsKind } from './news-entry.entity';

export interface NewsItem {
  id: string;
  projectId: string;
  projectName: string;
  projectColor: string;
  kind: NewsKind;
  title: string;
  body: string;
  important: boolean;
  authorName: string | null;
  goalUrl: string | null;
  publishedAt: Date;
  editedAt: Date | null;
  isNew: boolean;
  canEdit: boolean;
}

/** A change takes its texts from the goal, which has no limits of its own. */
const LIMITS = {
  notice: { title: 120, body: 2000, emptyBody: false },
  change: { title: 1000, body: 20000, emptyBody: true },
};

const PUSH_BODY = 180;

/** $1 is always the reader. A reopened goal hides its change by itself. */
const FROM = `FROM news_entries n
  JOIN projects p ON p.id = n.project_id
  LEFT JOIN tasks t ON t.id = n.task_id
  LEFT JOIN users a ON a.id = n.author_id`;
const READABLE = canReadProject('n.project_id', '$1');
const SHOWN = `n.taken_down_at IS NULL AND (n.task_id IS NULL OR t.goal_stage = 'done') AND ${READABLE}`;
const isNew = (since: string) => `(n.published_at > ${since}::timestamptz AND n.author_id IS DISTINCT FROM $1)`;
const columns = (since: string) => `n.id, n.project_id, p.name AS project_name, p.color, p.acronym, t.task_number,
  n.kind, n.title, n.body, n.important, n.published_at, n.edited_at, a.username AS author_name,
  ${isNew(since)} AS is_new,
  (n.author_id = $1 OR t.created_by_id = $1 OR EXISTS (SELECT 1 FROM users WHERE id = $1 AND is_admin)) IS TRUE AS can_edit`;

@Injectable()
export class NewsService {
  private readonly logger = new Logger(NewsService.name);

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly access: ProjectAccessService,
    private readonly push: PushService,
  ) {}

  async list(userId: string, query: ListNewsDto): Promise<{ since: Date; more: boolean; entries: NewsItem[] }> {
    const since = query.since ? new Date(query.since) : await this.seenAt(userId);
    const limit = query.limit ?? 30;
    const [beforeDate, beforeId] = query.before?.split('_') ?? [null, null];
    // Date.parse would turn February 30 into March 2, and the database refuses it.
    if (beforeDate && !isISO8601(beforeDate, { strict: true })) throw appError('VAL_REQUEST');
    const rows = await this.db.query(
      `SELECT ${columns('$2')} ${FROM}
       WHERE ${SHOWN}
         AND ($3::uuid IS NULL OR n.project_id = $3)
         AND ($4::text IS NULL OR n.kind = $4)
         AND ($5::timestamptz IS NULL OR (n.published_at, n.id) < ($5::timestamptz, $6::uuid))
       ORDER BY n.published_at DESC, n.id DESC LIMIT $7`,
      [userId, since, query.projectId ?? null, query.kind ?? null, beforeDate, beforeId, limit + 1],
    );
    return { since, more: rows.length > limit, entries: rows.slice(0, limit).map(view) };
  }

  async count(userId: string): Promise<{ count: number }> {
    const [row] = await this.db.query(
      `SELECT count(*)::int AS count ${FROM} WHERE ${SHOWN} AND ${isNew('$2')}`,
      [userId, await this.seenAt(userId)],
    );
    return { count: row.count };
  }

  /** Never moves back, and never past now: an entry that comes later must count as new. */
  async seen(userId: string, until: string): Promise<{ count: number }> {
    await this.db.query(
      `INSERT INTO news_visits (user_id, seen_at) VALUES ($1, LEAST($2::timestamptz, now()))
       ON CONFLICT (user_id) DO UPDATE SET seen_at = GREATEST(news_visits.seen_at, EXCLUDED.seen_at)`,
      [userId, new Date(until)],
    );
    return this.count(userId);
  }

  async create(userId: string, dto: CreateNoticeDto): Promise<NewsItem> {
    await this.access.assertProjectAccess(userId, dto.projectId);
    const { title, body } = this.texts('notice', dto.title, dto.body);
    const [made] = await this.db.query(
      `INSERT INTO news_entries (id, project_id, kind, title, body, important, author_id)
       VALUES (COALESCE($1, gen_random_uuid()), $2, 'notice', $3, $4, $5, $6)
       ON CONFLICT (id) DO NOTHING RETURNING id`,
      [dto.id ?? null, dto.projectId, title, body, dto.important ?? false, userId],
    );
    if (made) {
      if (dto.important) void this.tellReaders(userId, dto.projectId, made.id, title, body);
      return this.one(userId, made.id);
    }
    const [before] = await this.db.query('SELECT author_id FROM news_entries WHERE id = $1', [dto.id]);
    if (before?.author_id !== userId) throw appError('NEWS_NOT_FOUND');
    return this.one(userId, dto.id!);
  }

  async update(userId: string, id: string, dto: UpdateNewsDto): Promise<NewsItem> {
    const entry = await this.editable(userId, id);
    const { title, body } = this.texts(entry.kind, dto.title ?? entry.title, dto.body ?? entry.body);
    await this.db.query('UPDATE news_entries SET title = $2, body = $3, edited_at = now() WHERE id = $1', [id, title, body]);
    return this.one(userId, id);
  }

  async takeDown(userId: string, id: string): Promise<NewsItem> {
    await this.editable(userId, id);
    await this.db.query('UPDATE news_entries SET taken_down_at = COALESCE(taken_down_at, now()) WHERE id = $1', [id]);
    return this.one(userId, id);
  }

  async putBack(userId: string, id: string): Promise<NewsItem> {
    await this.editable(userId, id);
    await this.db.query('UPDATE news_entries SET taken_down_at = NULL WHERE id = $1', [id]);
    return this.one(userId, id);
  }

  /** One phone message to everyone who can open the project, except the writer. The notice stays when it fails. */
  private async tellReaders(authorId: string, projectId: string, entryId: string, title: string, body: string) {
    try {
      const readers = await this.access.listAssignableUsers(authorId, projectId);
      const text = body.length > PUSH_BODY ? `${body.slice(0, PUSH_BODY - 1).trimEnd()}…` : body;
      await Promise.all(
        readers.map((reader) =>
          this.push.notifyUser(reader.id, authorId, 'news', { kind: 'news', title, body: text, url: '/news' }),
        ),
      );
    } catch (error) {
      this.logger.error(
        `Could not send the phone message of notice ${entryId}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  /** Without a visit yet, everything since the person's account was made is new. */
  private async seenAt(userId: string): Promise<Date> {
    const [row] = await this.db.query(
      `SELECT COALESCE(v.seen_at, u.created_at::timestamptz) AS since
       FROM users u LEFT JOIN news_visits v ON v.user_id = u.id WHERE u.id = $1`,
      [userId],
    );
    return row?.since ?? new Date();
  }

  /** Also an entry that is taken down, so it can be put back. */
  private async one(userId: string, id: string): Promise<NewsItem> {
    const [row] = await this.db.query(`SELECT ${columns('$3')} ${FROM} WHERE n.id = $2 AND ${READABLE}`, [
      userId,
      id,
      await this.seenAt(userId),
    ]);
    if (!row) throw appError('NEWS_NOT_FOUND');
    return view(row);
  }

  private async editable(userId: string, id: string): Promise<NewsItem> {
    const entry = await this.one(userId, id);
    if (!entry.canEdit) throw appError('NEWS_EDIT_DENIED');
    return entry;
  }

  private texts(kind: NewsKind, rawTitle: string, rawBody: string) {
    const [title, body] = [rawTitle.trim(), rawBody.trim()];
    const limit = LIMITS[kind];
    if (!title || title.length > limit.title || body.length > limit.body || (!body && !limit.emptyBody)) {
      throw appError('VAL_REQUEST');
    }
    return { title, body };
  }
}

function view(row: any): NewsItem {
  return {
    id: row.id,
    projectId: row.project_id,
    projectName: row.project_name,
    projectColor: row.color,
    kind: row.kind,
    title: row.title,
    body: row.body,
    important: row.important,
    authorName: row.author_name,
    goalUrl: row.task_number === null ? null : goalAddress(formatTaskDisplayId(row.acronym, row.task_number)),
    publishedAt: row.published_at,
    editedAt: row.edited_at,
    isNew: row.is_new,
    canEdit: row.can_edit,
  };
}
