import { Injectable, Logger, NotFoundException, StreamableFile } from '@nestjs/common';
import type { QaRun } from './qa-run.entity';
import type { Evidence } from './events';
import { effectivePolicy, projectPolicy, usage } from './evidence-policy';
import { promisify } from 'node:util';
import { crc32, deflate, inflate } from 'node:zlib';
import { createHash, randomUUID } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { MinioStorageService } from '../storage/minio-storage.service';
import { mediaFits } from '../storage/media-quota.util';
import { verifiedProductionFrame } from './local-evidence';

const decompress = promisify(inflate);
const compress = promisify(deflate);

// Only accept bounded PNG frames, never paths, metadata payloads or trailing bytes.
async function normalizePng(image?: string) {
  if (typeof image !== 'string' || image.length > 900000 || !image.startsWith('iVBORw0KGgo'))
    return false;
  const bytes = Buffer.from(image, 'base64');
  if (bytes.length < 57 || bytes.toString('base64') !== image ||
      bytes.readUInt32BE(8) !== 13 || bytes.toString('latin1', 12, 16) !== 'IHDR' ||
      [16, 20].some((offset) => !bytes.readUInt32BE(offset) || bytes.readUInt32BE(offset) > 4096))
    return false;
  const channels = [1, 0, 3, 0, 2, 0, 4][bytes[25]];
  if (!channels || bytes[24] !== 8 || bytes[26] || bytes[27] || bytes[28]) return false;
  const stride = 1 + channels * bytes.readUInt32BE(16);
  const size = stride * bytes.readUInt32BE(20);
  const chunks: Buffer[] = [];
  for (let start = 8; start + 12 <= bytes.length;) {
    const end = start + 8 + bytes.readUInt32BE(start);
    if (end + 4 > bytes.length ||
        crc32(bytes.subarray(start + 4, end)) !== bytes.readUInt32BE(end)) return false;
    const type = bytes.toString('latin1', start + 4, start + 8);
    if (type === 'IEND') {
      if (!chunks.length || end !== start + 8 || end + 4 !== bytes.length) return false;
      let raw: Buffer;
      try {
        raw = await decompress(Buffer.concat(chunks), { maxOutputLength: size });
      } catch {
        return false; // Corrupt or oversized compressed scanlines.
      }
      if (raw.length !== size) return false;
      for (let i = 0; i < size; i += stride) if (raw[i] > 4) return false;
      const data = await compress(raw, { level: 9 });
      const chunk = Buffer.alloc(data.length + 12);
      chunk.writeUInt32BE(data.length);
      chunk.write('IDAT', 4);
      data.copy(chunk, 8);
      chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
      return Buffer.concat([bytes.subarray(0, 33), chunk, bytes.subarray(start)]);
    }
    if (type === 'IDAT') chunks.push(bytes.subarray(start + 8, end));
    else if (start !== 8 && !['sRGB', 'gAMA', 'cHRM', 'iCCP', 'pHYs'].includes(type)) return false;
    start = end + 4;
  }
  return false;
}

@Injectable()
export class Artifacts {
  constructor(
    private db: DataSource,
    private storage: MinioStorageService,
  ) {}
  private timer?: NodeJS.Timeout;
  private busy = false;
  onModuleInit() {
    this.timer = setInterval(() => void this.flush(), 5000);
  }
  onModuleDestroy() {
    clearInterval(this.timer);
  }

  async stagePair(tx: EntityManager, run: QaRun, frame: Evidence | undefined, outcome: string) {
    const skip = (captureReason?: string) => ({ before: null, after: null, captureReason });
    if (!frame || (!frame.before && !frame.after)) return skip(frame?.captureReason);
    if (run.state.environment.kind !== 'test' && !verifiedProductionFrame(frame)) return skip('production');
    if (!run.state.evidencePolicy?.maxBytes) return skip('off');
    const before = frame.before && await normalizePng(frame.before);
    const after = frame.after && await normalizePng(frame.after);
    if ((run.state.options.browser === 'local' && (!before || !after)) ||
        (frame.before && !before) || (frame.after && !after)) return skip('invalid-frame');

    // Lock before counting, in separate statements so a waiting transaction sees committed usage.
    const project = run.projectId;
    const policy = effectivePolicy(await projectPolicy(tx, project, true), run.state.evidencePolicy);
    if (!policy.maxBytes || policy.mode === 'off') return skip('off');
    if (policy.mode === 'failures' && !['failed', 'changed'].includes(outcome)) return skip('failures-only');
    const limit = policy.maxBytes;
    if (!this.storage.isR2Configured()) return skip('unavailable');
    await this.storage.lockMediaQuota(tx);
    let shared = await this.storage.sumCloudflareBytes(tx);
    let used = await usage(tx, project);
    const full = new Error('Quota exhausted');
    const stage = async (bytes?: Buffer) => {
      if (!bytes) return null;
      const digest = createHash('sha256').update(bytes).digest('hex');
      const [existing] = await tx.query(
        'SELECT id FROM qa_evidence_blobs WHERE project_id=$1 AND digest=$2 FOR UPDATE', [project, digest]);
      const id = existing?.id ?? randomUUID();
      if (!existing) {
        used += bytes.length;
        if (used > limit || !mediaFits(shared, bytes.length)) throw full;
        shared += bytes.length;
        await tx.query('INSERT INTO qa_evidence_blobs(id,project_id,digest,size,pending,bucket) VALUES ($1,$2,$3,$4,$5,$6)',
          [id, project, digest, bytes.length, bytes, this.storage.getR2Bucket()]);
      }
      const ref = randomUUID();
      await tx.query(`INSERT INTO qa_run_artifacts(ref,run_id,blob_id,expires)
        VALUES ($1,$2,$3,now()+make_interval(days => $4))`, [ref, run.id, id, policy.retentionDays]);
      return ref;
    };
    await tx.query('SAVEPOINT evidence_pair');
    try {
      const pair = { before: await stage(before || undefined), after: await stage(after || undefined) };
      await tx.query('RELEASE SAVEPOINT evidence_pair');
      return { ...pair, captureReason: undefined };
    } catch (error) {
      if (error !== full && (error as { code?: string }).code !== '53100') throw error;
      await tx.query('ROLLBACK TO SAVEPOINT evidence_pair');
      return skip('storage-full');
    }
  }

  async flush() {
    if (this.busy) return;
    this.busy = true;
    try {
      for (let i = 0; i < 20; i++) {
        const changed = await this.db.transaction(async (tx) => {
          const [blob] = await tx.query(`SELECT id,pending,bucket FROM qa_evidence_blobs b
            WHERE pending IS NOT NULL OR NOT EXISTS (SELECT FROM qa_run_artifacts WHERE blob_id=b.id)
            OR EXISTS (SELECT FROM qa_run_artifacts a WHERE a.blob_id=b.id AND
              (expires<=now() OR NOT EXISTS (SELECT FROM qa_runs WHERE id=a.run_id)))
            LIMIT 1 FOR UPDATE SKIP LOCKED`);
          if (blob) {
            await tx.query(`DELETE FROM qa_run_artifacts a WHERE blob_id=$1 AND
              (expires<=now() OR NOT EXISTS (SELECT FROM qa_runs WHERE id=a.run_id))`, [blob.id]);
            const [live] = await tx.query('SELECT 1 FROM qa_run_artifacts WHERE blob_id=$1 LIMIT 1', [blob.id]);
            const key = 'qa-runs/' + blob.id;
            if (!live) {
              await this.storage.deleteObject(key, blob.bucket);
              await tx.query('DELETE FROM qa_evidence_blobs WHERE id=$1', [blob.id]);
            } else if (blob.pending) {
              await this.storage.putObject(key, blob.pending, 'image/png', blob.bucket);
              await tx.query('UPDATE qa_evidence_blobs SET pending=NULL WHERE id=$1', [blob.id]);
            }
            return true;
          }
          const [row] =
            await tx.query(`SELECT ref,pending,expires<=now() OR NOT EXISTS (SELECT 1 FROM qa_runs WHERE id=run_id) AS discard
 FROM qa_run_artifacts WHERE blob_id IS NULL AND (pending IS NOT NULL OR expires<=now() OR NOT EXISTS (SELECT 1 FROM qa_runs WHERE id=run_id))
 ORDER BY expires LIMIT 1 FOR UPDATE SKIP LOCKED`);
          if (!row) return false;
          const key = 'qa-runs/' + row.ref;
          if (row.discard) {
            await this.storage.deleteObject(key);
            await tx.query('DELETE FROM qa_run_artifacts WHERE ref=$1', [row.ref]);
          } else {
            await this.storage.putObject(key, row.pending, 'image/png');
            await tx.query('UPDATE qa_run_artifacts SET pending=NULL WHERE ref=$1', [row.ref]);
          }
          return true;
        });
        if (!changed) break;
      }
    } catch {
      Logger.error('QA evidence storage unavailable, retrying', 'Artifacts');
    } finally {
      this.busy = false;
    }
  }
  async baseline(tx: EntityManager, project: string, key: string) {
    const [row] = await tx.query(
      `SELECT b.revision,b.run_id,b.ref,b.digest,a.ref IS NOT NULL AS available
       FROM qa_layout_baselines b
       LEFT JOIN qa_runs r ON r.id=b.run_id AND r.project_id=b.project_id
       LEFT JOIN qa_run_artifacts a ON a.run_id=r.id AND a.ref=b.ref AND a.expires>now()
       WHERE b.project_id=$1 AND b.key=$2 ORDER BY b.revision DESC LIMIT 1`,
      [project, key],
    );
    return row;
  }

  async get(runId: string, ref: string) {
    const [row] = await this.db.query(
      `SELECT COALESCE(b.pending,a.pending) AS pending,a.blob_id,b.bucket FROM qa_run_artifacts a
       LEFT JOIN qa_evidence_blobs b ON b.id=a.blob_id WHERE run_id=$1 AND ref=$2 AND expires>now()`,
      [runId, ref],
    );
    if (!row) throw new NotFoundException();
    return new StreamableFile(
      row.pending ?? (await this.storage.getObjectStream('qa-runs/' + (row.blob_id ?? ref), row.bucket)).stream,
      { type: 'image/png' },
    );
  }
}
