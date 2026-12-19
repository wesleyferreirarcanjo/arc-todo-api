import { Injectable, Logger, NotFoundException, StreamableFile } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { MinioStorageService } from '../storage/minio-storage.service';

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
