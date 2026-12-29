import { Injectable, Logger, StreamableFile } from '@nestjs/common';
import { isUUID } from 'class-validator';
import { createHash, randomUUID } from 'node:crypto';
import { buffer } from 'node:stream/consumers';
import { DataSource, EntityManager } from 'typeorm';
import { ProjectAccessService } from '../projects/project-access.service';
import { ProductService } from '../product/product.service';
import type { DesignFontFace } from '../design/design-paint.util';
import { MinioStorageService } from '../storage/minio-storage.service';
import { mediaFits } from '../storage/media-quota.util';
import { GenerationService } from './generation.service';
import { digest, key, list, only, ref, requireInput } from './plan';
import { catalogQueries, catalogRow, resource, runContext, saveRecords, sha, SourceRecord, visits } from './sources';

export const MAX_BYTES = 32 * 1024 * 1024;
const checksum = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
type Metadata = Record<string, any>;
interface Input {
  requestId: string;
  operation: string;
  jobId: string;
  unitId: string;
  lease: string;
  authorizationId: string;
  metadata: Metadata;
  ref: string;
  scope: { kind: string; target?: string; product: string; ids?: string[]; runId: string };
  fields?: string[];
  cursor?: string;
  records: SourceRecord[];
}

/** Where and when the filmed action happened: parts of the picture from 0 to 1, and milliseconds. */
function focus(f: Metadata, durationMs: number) {
  return f && Object.keys(f).sort().join() === 'atMs,h,w,x,y' && ['x','y','w','h'].every(k => f[k] >= 0 && f[k] <= 1) &&
    Number.isSafeInteger(f.atMs) && f.atMs >= 0 && f.atMs <= durationMs;
}

export function validateMedia(m: Metadata, bytes?: Buffer) {
  const { mime, size, purpose } = m;
  requireInput(m.consent === true && m.sanitized === true && m.complete === true &&
    sha(m.sha256) && Number.isSafeInteger(size) && size >= 12 && size <= MAX_BYTES);
  if (purpose === 'footage')
    requireInput(m.recordingAllowed === true && isUUID(m.runId) && Number.isSafeInteger(m.durationMs) &&
      m.durationMs > 0 && m.durationMs <= 30000 && (m.focus === undefined || focus(m.focus, m.durationMs)));
  if (['screenshot', 'crop', 'annotated'].includes(purpose)) requireInput(m.masked === true);
  const formats: Record<string, string[]> = {
    narration: ['audio/ogg', 'audio/mpeg', 'audio/wav', 'audio/webm'],
    screenshot: ['image/png'], crop: ['image/png'], annotated: ['image/png'],
    diagram: ['image/png', 'image/jpeg'], footage: ['video/webm', 'video/mp4'],
    video: ['video/webm', 'video/mp4'], pdf: ['application/pdf'],
  };
  requireInput(Object.prototype.hasOwnProperty.call(formats, purpose) && formats[purpose].includes(mime));
  if (!bytes) return;
  requireInput(bytes.length === size && checksum(bytes) === m.sha256);
  const start = bytes.toString('latin1', 0, 12);
  const signatures: Record<string, boolean> = {
    'image/png': bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' && bytes.toString('ascii', size - 8, size - 4) === 'IEND',
    'image/jpeg': bytes.readUInt16BE() === 0xffd8 && bytes.readUInt16BE(size - 2) === 0xffd9,
    'application/pdf': start.startsWith('%PDF-') && bytes.subarray(-1024).includes('%%EOF'),
    'audio/mpeg': start.startsWith('ID3') || (bytes.readUInt16BE() & 0xffe0) === 0xffe0,
    'audio/ogg': start.startsWith('OggS'),
    'audio/wav': start.startsWith('RIFF') && start.endsWith('WAVE'),
    'video/mp4': start.slice(4,8) === 'ftyp' && bytes.includes('moov') && bytes.includes('mdat'),
    'audio/webm': bytes.readUInt32BE() === 0x1a45dfa3 && bytes.includes('A_'),
    'video/webm': bytes.readUInt32BE() === 0x1a45dfa3 && bytes.includes('V_'),
  };
  requireInput(signatures[mime]);
}

@Injectable()
export class GenerationAssetsService {
  constructor(private db: DataSource, private access: ProjectAccessService, private jobs: GenerationService,
              private storage: MinioStorageService, private products: ProductService) {}

  async sources(owner: string, project: string, body: Input) {
    only(body, ['jobId', 'scope', 'fields', 'cursor']);
    only(body.scope, ['kind', 'target', 'product', 'ids', 'runId']);
    const { kind, target = 'web', product, ids, runId } = body.scope;
    requireInput(list(body.fields ?? [], f => ['body', 'excerpt', 'capture'].includes(String(f))) &&
      (!ids || list(ids, key, 10)) && ['web','desktop','mobile'].includes(target));
    const { organizationId } = await this.access.assertProjectAccess(owner, project);
    if (body.jobId) await this.db.transaction(tx => this.jobs.assertJob(tx, owner, project, body.jobId));
    if (target !== 'web') return { items: [], gaps: ['unsupported-' + target], next: null };
    if (kind === 'product' && product) {
      const fields = body.fields?.includes('body') ? 'id,title,kind,hash,updatedAt,body' : 'id,title,kind,hash,updatedAt';
      const result = await this.products.read(owner, organizationId, project, product,
        { cursor: body.cursor, limit: '10', ids: ids?.join(','), fields });
      return { ...result, items: result.items.map(({ body, ...row }) => ({
        ...row, ref: 'product:' + row.id, access: 'verified', contentHash: row.hash,
        body: row.kind !== 'image' && JSON.stringify(body ?? {}).length <= 2048 ? body : undefined,
      })), gaps: result.items.length ? [] : ['missing'] };
    }
    requireInput(typeof (body.cursor ?? '0') === 'string' && /^\d{1,6}$/.test(body.cursor ?? '0'));
    const offset = Number(body.cursor ?? 0);
    const page = (rows: Metadata[], gaps: string[] = []) => ({
      items: rows.slice(0, 10), next: rows.length > 10 ? String(offset + 10) : null,
      gaps: !rows.length && !gaps.length ? ['missing'] : gaps,
    });
    if (kind === 'product') {
      const result = await this.products.listMaps(owner, organizationId, project);
      return page(result.items.slice(offset));
    }
    return this.db.transaction(async tx => {
      if (Object.prototype.hasOwnProperty.call(catalogQueries, kind)) {
        const query = catalogQueries[kind as keyof typeof catalogQueries];
        const rows = await tx.query(`SELECT * FROM (${query}) s WHERE ($2::text[] IS NULL OR id::text=ANY($2))
          ORDER BY id LIMIT 11 OFFSET $3`, [project, ids ?? null, offset]);
        return page(rows.map((r: Parameters<typeof catalogRow>[0]) => ({ ...catalogRow(r), kind, access: 'verified' })));
      }
      if (kind === 'capture') {
        const run = await runContext(tx, owner, project, runId);
        if (!run) return page([], ['unavailable-or-denied']);
        const rows = await visits(tx, owner, project, runId);
        const gaps = run.state.branches.flatMap(b => run.revision.draft.steps.filter(s =>
          !['pass','fail'].includes(s.action) && !rows.some(r => r.capture.branchId === b.id && r.capture.stepId === s.id))
          .map(s => b.id + '/' + s.id + ':unvisited'));
        return page(rows.slice(offset).map(r => ({ ...r, access: r.capture.masked ? 'verified' : 'blocked' })), gaps.slice(0, 20));
      }
      requireInput(['saved','code','okf','asset'].includes(kind));
      const rows = await tx.query(`SELECT r.id,r.kind,r.metadata,r.expires,r.created_at,r.state,r.bucket IS NOT NULL AS asset
        FROM generation_resources r JOIN generation_jobs j ON j.id=r.job_id WHERE j.owner_id=$1 AND j.project_id=$2
        AND ($3='saved' OR ($3='asset' AND r.bucket IS NOT NULL) OR r.kind=$3)
        AND ($4::text[] IS NULL OR r.id::text=ANY($4)) ORDER BY r.created_at DESC, r.id LIMIT 11 OFFSET $5`,
        [owner, project, kind, ids ?? null, offset]);
      const items = [];
      for (const row of rows) {
        const value = (row.asset ? 'asset:' : 'source:') + row.id;
        const live = (await this.jobs.resolveRefs(tx, owner, project, product, [value])).has(value);
        const { locator, revision, contentHash, sha256, excerpt, capture, purpose, mime } = row.metadata;
        items.push({ ref: value, kind: row.kind, locator, revision, contentHash: contentHash ?? sha256 ?? digest(row.metadata),
          createdAt: row.created_at, expiresAt: row.expires, purpose, mime, access: live ? 'verified' : 'blocked',
          reason: live ? undefined : row.state !== 'ready' ? row.state : 'expired-or-changed',
          excerpt: live && ids && body.fields?.includes('excerpt') ? excerpt : undefined,
          capture: live && ids && body.fields?.includes('capture') ? capture : undefined });
      }
      return page(items);
    });
  }

  async save(owner: string, project: string, body: Input) {
    only(body, ['jobId','unitId','lease','records','requestId']);
    await this.access.assertProjectAccess(owner, project);
    return this.db.transaction(async tx => {
      await this.jobs.assertLease(tx, owner, project, body.jobId, body.unitId, body.lease);
      return this.jobs.mutate(tx, owner, project, 'source_save', body, () =>
        saveRecords(tx, owner, project, body.jobId, body.unitId, body.records));
    });
  }

  private async verified(tx: EntityManager, owner: string, project: string, value: string) {
    const row = await resource(tx, owner, project, value);
    requireInput(row && (await this.jobs.resolveRefs(tx, owner, project, row.product, [value])).has(value));
    return row;
  }

  private async dependencies(tx: EntityManager, owner: string, project: string, jobId: string, refs: string[]) {
    requireInput(list(refs, ref, 100));
    const job = await this.jobs.assertJob(tx, owner, project, jobId);
    const hashes = await this.jobs.resolveRefs(tx, owner, project, job.plan.product, refs);
    requireInput(refs.every(r => hashes.has(r)));
    return Object.fromEntries(hashes);
  }

  async storeResult(tx: EntityManager, owner: string, project: string, jobId: string, unitId: string, lease: string,
                    kind: 'chapter' | 'scene' | 'audit', data: Record<string, unknown>, sourceRefs: string[]) {
    await this.jobs.assertLease(tx, owner, project, jobId, unitId, lease);
    requireInput(Buffer.byteLength(JSON.stringify(data)) <= 256 * 1024);
    const hashes = await this.dependencies(tx, owner, project, jobId, sourceRefs);
    const id = randomUUID();
    await tx.query(`INSERT INTO generation_resources(id,job_id,unit_id,kind,metadata,hashes,expires)
      VALUES($1,$2,$3,$4,$5,$6,now()+interval '30 days')`, [id, jobId, unitId, kind, {kind, data}, hashes]);
    return 'source:' + id;
  }

  async readResult(tx: EntityManager, owner: string, project: string, value: string) {
    const row = await this.verified(tx, owner, project, value);
    requireInput(value.startsWith('source:'));
    return { kind: row.kind as string, data: (row.metadata.data ?? row.metadata) as Record<string, unknown> };
  }

  async readFrame(tx: EntityManager, owner: string, project: string, value: string, side: 'before' | 'after') {
    const row = await this.verified(tx, owner, project, value);
    requireInput(row.kind === 'capture');
    const [frame] = await tx.query(`SELECT b.id,b.bucket,b.pending,b.digest FROM qa_run_artifacts a
      JOIN qa_evidence_blobs b ON a.blob_id=b.id WHERE a.run_id=$1 AND a.ref=$2 AND a.expires>now()
      AND b.project_id=$3 FOR SHARE`, [row.metadata.runId, row.metadata.capture[side], project]);
    requireInput(frame);
    const bytes: Buffer = frame.pending ?? await buffer((await this.storage.getObjectStream('qa-runs/' + frame.id, frame.bucket)).stream);
    requireInput(checksum(bytes) === frame.digest);
    return bytes;
  }

  private async reserve(tx: EntityManager, owner: string, project: string, jobId: string, unitId: string, lease: string,
                        metadata: Metadata, bytes?: Buffer) {
    validateMedia(metadata, bytes);
    const hashes = await this.dependencies(tx, owner, project, jobId, metadata.sourceRefs ?? []);
    requireInput(this.storage.isR2Configured());
    await this.storage.lockMediaQuota(tx);
    requireInput(mediaFits(await this.storage.sumCloudflareBytes(tx), metadata.size));
    const id = randomUUID();
    const [row] = await tx.query(`INSERT INTO generation_resources
      (id,job_id,unit_id,kind,metadata,hashes,expires,state,lease,bucket,object_key,size_bytes,pending,transfer_id,transfer_until)
      VALUES($1,$2,$3,$4,$5,$6,now()+$7::interval,$8,$9,$10,$11,$12,$13,$14,now()+interval '5 minutes') RETURNING expires`,
      [id, jobId, unitId, metadata.purpose, metadata, hashes, bytes ? '30 days' : '5 minutes',
        bytes ? 'ready' : 'pending', lease, this.storage.getR2Bucket(), 'generation/' + id, metadata.size, bytes, id]);
    return { ref: 'asset:' + id, transferPath: '/projects/' + project + '/generation/transfer/' + id, expiresAt: row.expires };
  }

  async store(tx: EntityManager, owner: string, project: string, jobId: string, unitId: string, lease: string,
              purpose: 'pdf' | 'video' | 'screenshot' | 'crop' | 'annotated' | 'narration', mime: string,
              bytes: Buffer, sourceRefs: string[]) {
    await this.jobs.assertLease(tx, owner, project, jobId, unitId, lease);
    const metadata = { purpose, mime, size: bytes.length, sha256: checksum(bytes), sourceRefs,
      consent: true, sanitized: true, complete: true, masked: true };
    return (await this.reserve(tx, owner, project, jobId, unitId, lease, metadata, bytes)).ref;
  }

  async read(tx: EntityManager, owner: string, project: string, value: string) {
    const row = await this.verified(tx, owner, project, value);
    requireInput(row.bucket);
    const [file] = await tx.query('SELECT pending FROM generation_resources WHERE id=$1', [row.id]);
    const bytes: Buffer = file.pending ?? await buffer((await this.storage.getObjectStream(row.object_key, row.bucket)).stream);
    validateMedia(row.metadata, bytes);
    return { bytes, metadata: row.metadata as Metadata };
  }

  /** Fonts and pictures that the project uploaded to its Design. */
  async designFiles(tx: EntityManager, project: string, families: string[], ids: string[]) {
    const rows: { id: string; object_key: string; bucket: string | null; mime: string; size_bytes: number; font: DesignFontFace | null }[] =
      await tx.query(`SELECT a.id,a.object_key,a.bucket,a.mime,a.size_bytes,a.font FROM project_design_assets a
        JOIN project_designs d ON d.id=a.design_id WHERE d.project_id=$1
        AND (a.font->>'family'=ANY($2) OR (a.font IS NULL AND a.id::text=ANY($3))) ORDER BY a.id`, [project, families, ids]);
    requireInput(families.every(f => rows.some(r => r.font?.family === f)) && ids.every(id => rows.some(r => r.id === id)) &&
      rows.reduce((sum, r) => sum + r.size_bytes, 0) <= MAX_BYTES / 4);
    return rows.map(({ id, mime, font, object_key, bucket }) => ({ id, font, load: async () =>
      `data:${mime};base64,` + (await buffer((await this.storage.getObjectStream(object_key, bucket ?? undefined)).stream)).toString('base64') }));
  }

  async asset(owner: string, project: string, body: Input) {
    only(body, ['jobId','operation','unitId','lease','metadata','requestId','ref','authorizationId']);
    await this.access.assertProjectAccess(owner, project);
    const { jobId, unitId, operation, metadata: m, authorizationId } = body;
    return this.db.transaction(async tx => {
      if (operation === 'authorize') {
        only(m, ['runId','stepId','branchId','origin','consent']);
        requireInput(isUUID(m.runId) && m.consent === true && typeof m.origin === 'string');
        const [binding] = await tx.query(`SELECT c.* FROM generation_captures c JOIN generation_jobs j ON c.job_id=j.id
          WHERE c.run_id=$1 AND j.owner_id=$2 AND j.project_id=$3 AND c.expires>now()`, [m.runId, owner, project]);
        requireInput(binding);
        await this.jobs.assertLease(tx, owner, project, binding.job_id, binding.unit_id, binding.lease);
        const run = await runContext(tx, owner, project, m.runId);
        const branch = run?.state.branches.find(b => b.id === m.branchId);
        const attempt = branch?.attempts.at(-1);
        requireInput(run?.active && branch?.lease?.capture?.origin === m.origin && branch.lease.until > Date.now() &&
          run.allowed(branch.persona, m.origin) && attempt?.authorized && attempt.stepId === m.stepId &&
          ['click','fill','check','select','navigate','wait','assert'].includes(attempt.action));
        const authorizationId = randomUUID();
        const approval = { ...m, persona: branch.persona, revisionId: run.revision.id, seq: run.state.lastSeq ?? 0 };
        // One consent covers one clip. A filming test site films every step of the run.
        const [[updated]] = await tx.query(`UPDATE generation_captures SET authorization_id=$1,approval=$2,
          expires=CASE WHEN $5 THEN now()+interval '5 minutes' ELSE expires END
          WHERE run_id=$3 AND lease=$4 AND (authorization_id IS NULL OR $5) RETURNING run_id`,
          [authorizationId, approval, m.runId, binding.lease, run.films(branch.persona, m.origin)]);
        requireInput(updated);
        return { authorized: true, recordingAllowed: true, authorizationId, jobId: binding.job_id,
          unitId: binding.unit_id, revisionId: approval.revisionId, persona: approval.persona };
      }
      await this.jobs.assertJob(tx, owner, project, jobId);
      if (operation === 'inspect' || operation === 'fetch') {
        if (operation === 'fetch') {
          requireInput(ref(body.ref) && isUUID(body.ref.slice(6)));
          await tx.query(`SELECT r.id FROM generation_resources r JOIN generation_jobs j ON r.job_id=j.id
            WHERE r.id=$1 AND j.owner_id=$2 AND j.project_id=$3 FOR UPDATE OF r`, [body.ref.slice(6), owner, project]);
        }
        const row = await this.verified(tx, owner, project, body.ref);
        requireInput(row.bucket);
        const { purpose, size, sha256, mime, durationMs, eventId, stepId, focus } = row.metadata;
        const info = { ref: body.ref, purpose, size, sha256, mime, durationMs, eventId, stepId, focus, expiresAt: row.expires };
        if (operation === 'inspect') return info;
        const [[saved]] = await tx.query(`UPDATE generation_resources SET
          transfer_id=CASE WHEN transfer_id IS NOT NULL AND transfer_until>clock_timestamp() THEN transfer_id ELSE $1 END,
          transfer_until=CASE WHEN transfer_id IS NOT NULL AND transfer_until>clock_timestamp() THEN transfer_until
            ELSE least(expires,now()+interval '5 minutes') END WHERE id=$2 RETURNING transfer_id,transfer_until`,
          [randomUUID(), row.id]);
        return { ...info, transferPath: '/projects/' + project + '/generation/transfer/' + saved.transfer_id, expiresAt: saved.transfer_until };
      }
      requireInput(['prepare','finalize','bind'].includes(operation));
      let lease = body.lease, approval: Metadata | undefined;
      if (authorizationId) {
        requireInput(isUUID(authorizationId) && !lease);
        const [binding] = await tx.query(`SELECT * FROM generation_captures WHERE authorization_id=$1
          AND job_id=$2 AND unit_id=$3 AND expires>now() FOR UPDATE`, [authorizationId, jobId, unitId]);
        requireInput(binding);
        lease = binding.lease;
        approval = binding.approval;
      }
      await this.jobs.assertLease(tx, owner, project, jobId, unitId, lease);
      return this.jobs.mutate(tx, owner, project, 'asset-' + operation, body, async () => {
        if (operation === 'bind') {
          only(m, ['runId']);
          requireInput(!authorizationId && (await runContext(tx, owner, project, m.runId))?.active);
          await tx.query(`INSERT INTO generation_captures(run_id,job_id,unit_id,lease,expires)
            VALUES ($1,$2,$3,$4,now()+interval '5 minutes') ON CONFLICT(run_id) DO UPDATE
            SET job_id=$2,unit_id=$3,lease=$4,authorization_id=NULL,approval=NULL,expires=excluded.expires`,
            [m.runId, jobId, unitId, lease]);
          return { bound: true };
        }
        if (operation === 'prepare') {
          only(m, ['purpose','mime','size','sha256','consent','sanitized','complete','masked','sourceRefs',
            ...(m?.purpose === 'footage' ? ['runId','revisionId','stepId','branchId','origin','persona','durationMs','recordingAllowed','focus'] : [])]);
          const metadata = { ...m };
          if (m.purpose === 'footage') {
            requireInput(approval && !approval.ref && ['runId','branchId','revisionId','persona','origin','stepId']
              .every(k => approval![k] === m[k]));
            const visit = (await visits(tx, owner, project, m.runId)).find(v =>
              v.capture.seq > approval.seq && v.capture.branchId === m.branchId);
            requireInput(visit?.capture.masked && visit.capture.stepId === m.stepId);
            metadata.eventId = visit.id;
            metadata.visitHash = visit.contentHash;
          } else requireInput(!authorizationId && ['diagram','narration','screenshot','pdf','video'].includes(m.purpose));
          const result = await this.reserve(tx, owner, project, jobId, unitId, lease, metadata);
          if (approval) await tx.query('UPDATE generation_captures SET approval=$1 WHERE authorization_id=$2',
            [{ ...approval, ref: result.ref }, authorizationId]);
          return result;
        }
        requireInput((!approval || approval.ref === body.ref) && ref(body.ref) && body.ref.startsWith('asset:') && isUUID(body.ref.slice(6)));
        const [[saved]] = await tx.query(`UPDATE generation_resources SET state='ready', expires=now()+interval '30 days',
          transfer_id=NULL,lease=NULL WHERE id=$1 AND job_id=$2 AND unit_id=$3 AND lease=$4 AND state='uploaded'
          AND expires>clock_timestamp() RETURNING expires`, [body.ref.slice(6), jobId, unitId, lease]);
        requireInput(saved);
        await this.verified(tx, owner, project, body.ref);
        return { ref: body.ref, expiresAt: saved.expires };
      });
    });
  }

  async transfer(owner: string, project: string, id: string, file?: Express.Multer.File) {
    await this.access.assertProjectAccess(owner, project);
    return this.db.transaction(async tx => {
      const [row] = await tx.query(`SELECT r.id,r.job_id,r.unit_id,r.lease,r.metadata,r.state FROM generation_resources r
        JOIN generation_jobs j ON j.id=r.job_id WHERE j.owner_id=$1 AND j.project_id=$2 AND r.transfer_id=$3
        AND r.transfer_until>clock_timestamp() AND r.expires>clock_timestamp()`, [owner, project, id]);
      requireInput(row);
      const value = 'asset:' + row.id;
      if (file) {
        requireInput(row.state === 'pending' && file.buffer && row.metadata.mime === file.mimetype);
        await this.jobs.assertLease(tx, owner, project, row.job_id, row.unit_id, row.lease);
        validateMedia(row.metadata, file.buffer);
        const [, count] = await tx.query(`UPDATE generation_resources SET pending=$1,state='uploaded'
          WHERE id=$2 AND state='pending' AND expires>clock_timestamp()`, [file.buffer, row.id]);
        requireInput(count === 1);
        return { ref: value };
      }
      requireInput(row.state === 'ready');
      const { bytes, metadata } = await this.read(tx, owner, project, value);
      return new StreamableFile(bytes, { type: metadata.mime, disposition: 'attachment' });
    });
  }

  // Commit the outbox entry before touching storage. A rollback cannot strand an untracked object.
  private timer?: NodeJS.Timeout;
  onModuleInit() {
    this.timer = setInterval(() => void this.flush().catch(() => Logger.error('Generation storage unavailable, retrying')), 5000);
  }
  onModuleDestroy() { clearInterval(this.timer); }
  async flush() {
    await this.db.transaction(async tx => {
      const [row] = await tx.query(`SELECT id,pending,object_key,bucket,metadata,expires<=now() AS expired FROM generation_resources
        WHERE expires<=now() OR (pending IS NOT NULL AND state='ready') ORDER BY expires LIMIT 1 FOR UPDATE SKIP LOCKED`);
      if (!row) return;
      if (row.expired) {
        if (row.bucket) await this.storage.deleteObject(row.object_key, row.bucket);
        await tx.query('DELETE FROM generation_resources WHERE id=$1', [row.id]);
      } else {
        await this.storage.putObject(row.object_key, row.pending, row.metadata.mime, row.bucket);
        await tx.query('UPDATE generation_resources SET pending=NULL WHERE id=$1', [row.id]);
      }
    });
  }
}
