import { Injectable, Logger, NotFoundException, StreamableFile } from '@nestjs/common';
import type { QaRun } from './qa-run.entity';
import type { Evidence } from './events';
import { crc32 } from 'node:zlib';
import { randomUUID } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { MinioStorageService } from '../storage/minio-storage.service';

// Only accept bounded PNG frames, never paths, metadata payloads or trailing bytes.
function localPng(image?: string) {
  if (typeof image !== 'string' || image.length > 900000 || !image.startsWith('iVBORw0KGgo'))
    return false;
  const bytes = Buffer.from(image, 'base64');
  if (bytes.length < 57 || bytes.toString('base64') !== image ||
      bytes.readUInt32BE(8) !== 13 || bytes.toString('latin1', 12, 16) !== 'IHDR' ||
      [16, 20].some((offset) => !bytes.readUInt32BE(offset) || bytes.readUInt32BE(offset) > 4096))
    return false;
  let data = false;
  for (let start = 8; start + 12 <= bytes.length;) {
    const end = start + 8 + bytes.readUInt32BE(start);
    if (end + 4 > bytes.length ||
        crc32(bytes.subarray(start + 4, end)) !== bytes.readUInt32BE(end)) return false;
    const type = bytes.toString('latin1', start + 4, start + 8);
    if (type === 'IEND') return data && end === start + 8 && end + 4 === bytes.length;
    if (type === 'IDAT') data = true;
    else if (start !== 8 && !['sRGB', 'gAMA', 'cHRM', 'pHYs'].includes(type)) return false;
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

  async stagePair(tx: EntityManager, run: QaRun, frame: Evidence | undefined, _outcome: string) {
    const local = run.state.options.browser === 'local';
    if (!frame) return { before: null, after: null, captureReason: undefined };
    if (local && (!localPng(frame.before) || !localPng(frame.after)))
      return { before: null, after: null, captureReason: frame.captureReason ?? 'invalid-frame' };
    // Preserve the attempt if the second frame exhausts storage. Other DB errors must propagate.
    if (local) await tx.query('SAVEPOINT evidence_pair');
    try {
      const before = await this.stage(tx, run.id, frame.before);
      const after = await this.stage(tx, run.id, frame.after);
      if (local) await tx.query('RELEASE SAVEPOINT evidence_pair');
      return { before, after, captureReason: undefined };
    } catch (error) {
      if (!local || (error as { code?: string }).code !== '53100') throw error;
      await tx.query('ROLLBACK TO SAVEPOINT evidence_pair');
      return { before: null, after: null, captureReason: 'storage-full' };
    }
  }

  // Commit masked bytes with the attempt first. A retry overwrites the same private key.
  async stage(tx: EntityManager, runId: string, image?: string) {
    if (typeof image !== 'string' || image.length > 900000 || !image.startsWith('iVBORw0KGgo'))
      return null;
    const bytes = Buffer.from(image, 'base64');
    if (
      bytes.length < 45 ||
      bytes.readUInt32BE(16) > 4096 ||
      bytes.readUInt32BE(20) > 4096 ||
      bytes.subarray(-8).toString('hex') !== '49454e44ae426082'
    )
      return null;
    const ref = randomUUID();
    await tx.query('INSERT INTO qa_run_artifacts(ref,run_id,pending) VALUES ($1,$2,$3)', [
      ref,
      runId,
      bytes,
    ]);
    return ref;
  }
  async flush() {
    if (this.busy) return;
    this.busy = true;
    try {
      for (let i = 0; i < 20; i++) {
        const changed = await this.db.transaction(async (tx) => {
          const [row] =
            await tx.query(`SELECT ref,pending,expires<=now() OR NOT EXISTS (SELECT 1 FROM qa_runs WHERE id=run_id) AS discard
 FROM qa_run_artifacts WHERE pending IS NOT NULL OR expires<=now() OR NOT EXISTS (SELECT 1 FROM qa_runs WHERE id=run_id)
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
  async get(runId: string, ref: string) {
    const [row] = await this.db.query(
      'SELECT pending FROM qa_run_artifacts WHERE run_id=$1 AND ref=$2 AND expires>now()',
      [runId, ref],
    );
    if (!row) throw new NotFoundException();
    return new StreamableFile(
      row.pending ?? (await this.storage.getObjectStream('qa-runs/' + ref)).stream,
      { type: 'image/png' },
    );
  }
}
