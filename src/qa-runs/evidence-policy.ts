import { BadRequestException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';

export type EvidencePolicy = {
  mode: 'all' | 'failures' | 'off';
  retentionDays: number;
  maxBytes: number | null;
};

export function parsePolicy(input: unknown): EvidencePolicy {
  const { mode = 'all', retentionDays = 30, maxBytes = null } = (input ?? {}) as EvidencePolicy;
  if (!['all', 'failures', 'off'].includes(mode) ||
      !Number.isSafeInteger(retentionDays) || retentionDays < 1 || retentionDays > 3650000 ||
      (maxBytes === null ? mode !== 'off' : !Number.isSafeInteger(maxBytes) || maxBytes < 1))
    throw new BadRequestException('Invalid evidence policy');
  return { mode, retentionDays, maxBytes };
}

export async function projectPolicy(tx: EntityManager, project: string, lock = false): Promise<EvidencePolicy> {
  const [row] = await tx.query(
    'SELECT mode, retention_days, max_bytes FROM qa_evidence_policy WHERE project_id=$1' +
      (lock ? ' FOR UPDATE' : ''), [project]);
  return row ? parsePolicy({ mode: row.mode, retentionDays: row.retention_days,
    maxBytes: row.max_bytes == null ? null : Number(row.max_bytes) })
    : { mode: 'all', retentionDays: 30, maxBytes: null };
}

export function effectivePolicy(current: EvidencePolicy, pinned?: EvidencePolicy): EvidencePolicy {
  const maxBytes = pinned?.maxBytes && current.maxBytes ? Math.min(pinned.maxBytes, current.maxBytes) : null;
  const modes = [current.mode, pinned?.mode];
  return {
    mode: !maxBytes || modes.includes('off') ? 'off' : modes.includes('failures') ? 'failures' : 'all',
    maxBytes,
    retentionDays: Math.min(current.retentionDays, pinned?.retentionDays ?? 30),
  };
}

export async function usage(tx: EntityManager, project: string) {
  // Legacy objects have no stored length. Reserve the old 900000-character base64 maximum.
  const [row] = await tx.query(`SELECT
    COALESCE((SELECT sum(size) FROM qa_evidence_blobs WHERE project_id=$1),0) +
    COALESCE((SELECT sum(COALESCE(octet_length(a.pending),675000)) FROM qa_run_artifacts a
      JOIN qa_runs r ON r.id=a.run_id WHERE r.project_id=$1 AND a.blob_id IS NULL),0) AS used`, [project]);
  return Number(row.used);
}
