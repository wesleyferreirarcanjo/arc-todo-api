import {
  BadRequestException, HttpException, Inject, Injectable, NotFoundException, Optional,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { User } from '../users/user.entity';
import { ProjectAccessService } from '../projects/project-access.service';
import { SkillComment } from './skill-comment.entity';
import { SkillEntry, SkillSnapshotState } from './skill-entry.entity';
import { agents, fields, kinds, requireValid, SnapshotDto, uuid, validateSnapshot } from './snapshot.dto';

export interface SnapshotResult {
  revision: string;
  changed: boolean;
  partial: boolean;
  lastSuccessfulAt: Date | null;
  unavailableSources: string[];
}

export const SKILL_REFRESH = Symbol('SKILL_REFRESH');
interface RefreshCompletion {
  completeSnapshot(manager: EntityManager, ownerId: string, snapshot: SnapshotDto, result: SnapshotResult): Promise<void>;
}

const pageSize = 50;
type Counts = Record<string, number>;
type Link = { id: string; name: string; kind: string };

function cursor(value: unknown) {
  if (value === undefined) return [null, null];
  requireValid(typeof value === 'string' && /^[\w-]{1,2048}$/.test(value));
  let data: unknown;
  try {
    data = JSON.parse(Buffer.from(value, 'base64url').toString());
  } catch {
    throw new BadRequestException();
  }
  requireValid(Array.isArray(data) && data.length === 2 && typeof data[0] === 'string'
    && data[0].length <= 512 && !data[0].includes('\0'));
  return [data[0], uuid(data[1])];
}

@Injectable()
export class SkillLibraryService {
  constructor(
    private readonly db: DataSource,
    private readonly access: ProjectAccessService,
    @Optional() @Inject(SKILL_REFRESH) private readonly refresh?: RefreshCompletion,
  ) {}

  async snapshot(ownerId: string, input: unknown): Promise<SnapshotResult> {
    validateSnapshot(input);
    const { sourceId, revision, partitions, requestId } = input;
    if (requestId && !this.refresh) throw new NotFoundException();
    return this.db.transaction(async manager => {
      // Serialize first inserts as well as replacements, without locking a whole inventory table.
      await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [ownerId + ':' + sourceId]);
      const state = await manager.findOneBy(SkillSnapshotState, { ownerId, sourceId });
      const capturedAt = new Date(input.capturedAt);
      const changed = state?.revision !== revision;
      if (state && (changed ? capturedAt <= state.capturedAt : requestId && capturedAt < state.capturedAt)) throw new BadRequestException();
      const unavailable = new Set(state?.unavailableSources);
      let lastSuccessfulAt = state?.lastSuccessfulAt ?? null;
      if (changed) {
        for (const partition of partitions) {
          const { key, entries, complete } = partition;
          if (complete) {
            unavailable.delete(key);
            await manager.query(`
              UPDATE skill_entries e SET retired = true
              WHERE owner_id = $1 AND source_id = $2 AND partition_key = $3 AND NOT retired
              AND (kind,source_key) NOT IN (
                SELECT item->>'kind', item->>'sourceKey' FROM jsonb_array_elements($4::jsonb) item
              )`, [ownerId, sourceId, key, JSON.stringify(entries.map(({ kind, sourceKey }) => ({ kind, sourceKey })))]);
          } else {
            unavailable.add(key);
          }
          if (entries.length) {
            await manager.upsert(SkillEntry, entries.map(({ kind, sourceKey, links, ...metadata }) => ({
              ownerId, publisherId: ownerId, sourceId, partitionKey: key, kind, sourceKey, metadata, links, retired: false,
            })), ['ownerId', 'sourceId', 'partitionKey', 'kind', 'sourceKey']);
          }
        }
      }
      // A paired scan can confirm fresh data without changing its content revision.
      if (changed || requestId) {
        if (!unavailable.size) lastSuccessfulAt = new Date();
        await manager.upsert(SkillSnapshotState, {
          ownerId, sourceId, revision, capturedAt, lastSuccessfulAt, unavailableSources: [...unavailable],
        }, ['ownerId', 'sourceId']);
      }
      const result = { revision, changed, partial: !!unavailable.size, lastSuccessfulAt, unavailableSources: [...unavailable] };
      if (requestId && this.refresh) await this.refresh.completeSnapshot(manager, ownerId, input, result);
      return result;
    });
  }

  private async project(userId: string, projectId: string) {
    try {
      await this.access.assertProjectAccess(userId, projectId);
    } catch (error) {
      if (error instanceof HttpException && [403, 404].includes(error.getStatus())) throw new NotFoundException();
      throw error;
    }
  }

  private async entry(userId: string, id: string) {
    const row = await this.db.manager.findOneBy(SkillEntry, { id: uuid(id), retired: false });
    if (!row) throw new NotFoundException();
    if (row.projectId) await this.project(userId, row.projectId);
    else if (row.ownerId !== userId) throw new NotFoundException();
    return row;
  }

  async list(userId: string, query: unknown) {
    fields(query, ['scope', 'projectId', 'q', 'kind', 'source', 'tags', 'agent', 'cursor']);
    const { scope, kind, source, agent, q } = query;
    requireValid(scope === 'mine' || scope === 'project');
    const projectId = scope === 'project' ? uuid(query.projectId) : null;
    if (projectId) await this.project(userId, projectId);
    else requireValid(query.projectId === undefined);
    requireValid(kind === undefined || kinds.some(k => k === kind));
    requireValid(agent === undefined || agents.some(a => a === agent));
    for (const field of [source, q, query.tags]) {
      requireValid(field === undefined || (typeof field === 'string' && field.length <= 4096 && !field.includes('\0')));
    }
    const tags = typeof query.tags === 'string' ? query.tags.split(',').map(t => t.trim()) : [];
    requireValid(tags.length <= 64 && tags.every(t => t.length && t.length <= 64));
    const [afterName, afterId] = cursor(query.cursor);
    const [page]: [{
      items: { id: string; sortName: string; name: string }[] | null;
      tags: Counts | null; sources: Counts | null; kinds: Counts | null; total: number;
    }] = await this.db.query(`
      WITH matches AS (
        SELECT id, kind, publisher_id, project_id, lower(metadata->>'name') AS sort_name,
          metadata - 'instructions' - 'filePath' - 'usage' - 'excerpt' AS info
        FROM skill_entries
        WHERE ${projectId ? 'project_id' : 'owner_id'} = $1 AND NOT retired
          AND ($2::text IS NULL OR kind = $2)
          AND ($3::text IS NULL OR metadata->>'provider' = $3)
          AND (metadata->'tags') ?& $4::text[]
          AND ($5::text IS NULL OR metadata->'agentModes'->>$5 IN ('auto','manual','agent-only'))
          AND ($6::text IS NULL OR strpos(lower(concat_ws(' ', metadata->>'name', metadata->>'summary',
            metadata->>'provider', metadata->>'repository', metadata->>'tags')), lower($6)) > 0)
      ), page AS (
        SELECT m.*, u.username FROM matches m JOIN users u ON u.id = m.publisher_id
        WHERE $7::text IS NULL OR (sort_name, m.id) > ($7, $8::uuid)
        ORDER BY sort_name, m.id LIMIT ${pageSize + 1}
      )
      SELECT (SELECT count(*)::int FROM matches) AS total,
        (SELECT jsonb_object_agg(tag,n) FROM (
          SELECT tag, count(*) AS n FROM matches, jsonb_array_elements_text(info->'tags') tag GROUP BY tag
        ) t) AS tags,
        (SELECT jsonb_object_agg(source,n) FROM (
          SELECT info->>'provider' AS source, count(*) AS n FROM matches GROUP BY 1
        ) s) AS sources,
        (SELECT jsonb_object_agg(kind,n) FROM (SELECT kind, count(*) AS n FROM matches GROUP BY kind) k) AS kinds,
        (SELECT jsonb_agg(info || jsonb_build_object('id',id,'kind',kind,'projectId',project_id,
          'scope',CASE WHEN project_id IS NULL THEN 'mine' ELSE 'project' END,
          'publisherId',publisher_id,'publisherName',username,'sortName',sort_name)
          ORDER BY sort_name, id) FROM page) AS items
    `, [projectId ?? userId, kind, source, tags, agent, q, afterName, afterId]);
    const rows = page.items ?? [];
    const last = rows[pageSize - 1];
    const nextCursor = rows.length > pageSize
      ? Buffer.from(JSON.stringify([last.sortName, last.id])).toString('base64url') : null;
    const states = projectId ? [] : await this.db.manager.findBy(SkillSnapshotState, { ownerId: userId });
    const unavailableSources = [...new Set(states.flatMap(s => s.unavailableSources))];
    const lastSuccessfulAt = states.reduce<Date | null>((last, s) =>
      s.lastSuccessfulAt && (!last || last < s.lastSuccessfulAt) ? s.lastSuccessfulAt : last, null);
    return {
      items: rows.slice(0, pageSize).map(({ sortName, ...item }) => item), nextCursor, total: page.total,
      facets: { tags: page.tags ?? {}, sources: page.sources ?? {}, kinds: page.kinds ?? {} },
      lastSuccessfulAt, partial: !!unavailableSources.length, unavailableSources,
    };
  }

  private async links(entry: SkillEntry, manager: EntityManager, shareTo?: string): Promise<Link[]> {
    if (!entry.links.length) return [];
    if (entry.projectId) {
      return manager.query(`
        SELECT id, kind, metadata->>'name' AS name FROM skill_entries
        WHERE project_id = $1 AND NOT retired AND id = ANY($2::uuid[]) ORDER BY name, id
      `, [entry.projectId, entry.links.map(link => 'id' in link ? link.id : null)]);
    }
    // A link lacks a partition key. Ambiguous targets must not select an arbitrary copy.
    const privateLinks: Link[] = await manager.query(`
      WITH matches AS (
        SELECT id, kind, metadata->>'name' AS name, count(*) OVER (PARTITION BY kind,source_key) AS n
        FROM skill_entries WHERE owner_id = $1 AND source_id = $2 AND NOT retired
        AND (kind,source_key) IN (
          SELECT link->>'kind', link->>'sourceKey' FROM jsonb_array_elements($3::jsonb) link
        )
      ) SELECT id, kind, name FROM matches WHERE n = 1 ORDER BY name, id
    `, [entry.ownerId, entry.sourceId, JSON.stringify(entry.links)]);
    if (!shareTo || !privateLinks.length) return privateLinks;
    return manager.query(`
      SELECT id, kind, metadata->>'name' AS name FROM skill_entries
      WHERE project_id = $1 AND NOT retired AND original_id = ANY($2::uuid[])
    `, [shareTo, privateLinks.map(link => link.id)]);
  }

  async detail(userId: string, id: string, query: unknown = {}) {
    fields(query, ['scope', 'projectId']);
    const row = await this.entry(userId, id);
    const scope = row.projectId ? 'project' : 'mine';
    if (query.scope !== undefined && query.scope !== scope) throw new NotFoundException();
    if (query.projectId !== undefined && uuid(query.projectId) !== row.projectId) throw new NotFoundException();
    const publisher = await this.access.findPublicUsersByIds([row.publisherId]);
    return {
      id: row.id, kind: row.kind, scope, projectId: row.projectId, ...row.metadata,
      publisherId: row.publisherId, publisherName: publisher.get(row.publisherId)?.username,
      links: await this.links(row, this.db.manager),
    };
  }

  async share(userId: string, id: string, input: unknown) {
    fields(input, ['projectId']);
    const projectId = uuid(input.projectId);
    await this.project(userId, projectId);
    const sharedId = await this.db.transaction(async manager => {
      const original = await manager.findOne(SkillEntry, {
        where: { id: uuid(id), ownerId: userId, retired: false }, lock: { mode: 'pessimistic_read' },
      });
      if (!original) throw new NotFoundException();
      const { name, provider, repository, summary, tags, usage, instructions, excerpt, revision } = original.metadata;
      const sharedProvider = provider === 'Mine'
        ? (await manager.findOneOrFail(User, { where: { id: userId }, select: ['username'] })).username
        : provider;
      const publicTags = tags.filter(tag => !/^(codex|claude(?: code)?|antigravity)$/i.test(tag));
      const links = await this.links(original, manager, projectId);
      const result = await manager.upsert(SkillEntry, {
        projectId, originalId: original.id, publisherId: userId, kind: original.kind,
        metadata: { name, provider: sharedProvider, repository, summary, tags: publicTags, usage, instructions, excerpt, revision },
        links: links.map(({ id }) => ({ id })),
      }, ['projectId', 'originalId']);
      return result.identifiers[0].id;
    });
    return this.detail(userId, sharedId);
  }

  async comments(userId: string, id: string) {
    const entry = await this.entry(userId, id);
    return this.db.query(`
      SELECT c.id, c.author_id AS "authorId", u.username AS "authorName", c.body, c.created_at AS "createdAt"
      FROM skill_comments c JOIN users u ON u.id = c.author_id
      WHERE entry_id = $1 ORDER BY c.created_at, c.id
    `, [entry.id]);
  }

  async comment(userId: string, id: string, input: unknown) {
    fields(input, ['body']);
    requireValid(typeof input.body === 'string' && input.body.trim() && input.body.length <= 8000 && !input.body.includes('\0'));
    const entry = await this.entry(userId, id);
    const saved = await this.db.getRepository(SkillComment).save({
      entryId: entry.id, authorId: userId, body: input.body.trim(),
    });
    const author = await this.access.findPublicUsersByIds([userId]);
    return {
      id: saved.id, authorId: userId, authorName: author.get(userId)?.username,
      body: saved.body, createdAt: saved.createdAt,
    };
  }
}
