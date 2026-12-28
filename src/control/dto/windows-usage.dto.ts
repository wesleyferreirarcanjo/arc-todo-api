import { BadRequestException } from '@nestjs/common';
import { isUUID } from 'class-validator';
import type { TokenUsage } from '../token-usage.entity';

type WindowsRow = Omit<TokenUsage, 'id' | 'createdAt'>;
type Check = (value: unknown) => boolean;
const uuid: Check = v => typeof v === 'string' && isUUID(v);
const count: Check = v => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 2147483647;
const cost: Check = v => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const oneOf = (...allowed: string[]): Check => v => typeof v === 'string' && allowed.includes(v);
const worker: Check = v => uuid(v) || (typeof v === 'string' && (
  v === 'manager' || (v.startsWith('child-') && uuid(v.slice(6))) ||
  /^(gpt-6-luna|gpt-6\.1-terra|helium|claude-haiku-5-5|claude-sonnet-5-6)-\d{1,10}$/.test(v)
));
const stage = oneOf('recognition','planning','tool','firstAudio','playback');
const money = {
  estimatedInputTokens: count, estimatedOutputTokens: count,
  reportedInputTokens: count, reportedOutputTokens: count,
  cachedInputTokens: count, reasoningOutputTokens: count, cacheWriteTokens: count,
  costDelta: cost, estimatedCostUsd: cost,
  costCurrency: (v: unknown) => typeof v === 'string' && /^[A-Z]{1,8}$/.test(v),
  costProvenance: oneOf('reported','estimated'),
  pricingVersion: oneOf('luna-2026-12-28','terra-2026-12-28','haiku-2026-12-28','sonnet-2026-12-28'),
  pricingReason: oneOf('missing_rate','missing_usage','invalid_usage','unknown_cache_ttl','invalid_catalog'),
};
const fields: Record<keyof WindowsRow, Check> = {
  ...money, machineId: uuid, arcTodoUserId: uuid, source: oneOf('arc-windows'),
  turnId: uuid, sessionId: uuid, controlSessionId: uuid, runId: uuid, actionId: uuid,
  workerId: worker, parentWorkerId: worker, role: oneOf('manager','worker','observer','child'),
  executionOrigin: oneOf('acp','terminal'), counterBasis: oneOf('turn','cumulative','mixed'),
  sessionKind: oneOf('voice','remote'), recordKind: oneOf('turn','summary'),
  occurredAt: v => typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v)
    && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v,
  outcome: oneOf('completed','failed','cancelled','interrupted'),
  errorCode: oneOf('acp','terminal','cancelled','interrupted','session','tool','playback'),
  provider: oneOf('claude','codex','antigravity'),
  model: oneOf('gpt-6-luna','gpt-6.1-terra','claude-haiku-5-5','claude-sonnet-5-6','helium'),
  effort: oneOf('low','medium'), category: oneOf('mixed'),
  durationMs: count, retryCount: count, actionCount: count, attemptCount: count, errorCount: count,
  complete: v => typeof v === 'boolean',
  stageTimingsMs: v => typeof v === 'object' && v !== null && !Array.isArray(v)
    && Object.entries(v).every(([key,n]) => stage(key) && count(n)),
};

function invalid(): never { throw new BadRequestException('Invalid Windows usage'); }

/** Accept only metric dimensions. Never copy unknown input properties to the entity. */
export function windowsUsage(dto: Record<string, unknown>): WindowsRow {
  if (Buffer.byteLength(JSON.stringify(dto)) > 8192 ||
      Object.keys(dto).some(key => !Object.prototype.hasOwnProperty.call(fields,key))) invalid();
  // Pre-session agents supplied only the authenticated control session.
  const legacy = !!dto.controlSessionId &&
    ['sessionId','sessionKind','recordKind','occurredAt','outcome'].every(key =>
      dto[key] === undefined || dto[key] === '');
  if (legacy) {
    if ((dto.retryCount !== undefined && dto.retryCount !== 0) ||
        (dto.stageTimingsMs !== undefined && JSON.stringify(dto.stageTimingsMs) !== '{}')) invalid();
    dto = { ...dto, sessionId: dto.controlSessionId, sessionKind: 'remote',
      recordKind: 'turn', occurredAt: null, outcome: null, retryCount: null, stageTimingsMs: null };
  }
  const row: Record<string, unknown> = {};
  for (const [key, check] of Object.entries(fields)) {
    const value = dto[key] ?? null;
    if (value !== null && !check(value)) invalid();
    row[key] = value;
  }
  for (const key of ['machineId','arcTodoUserId','source','turnId','runId','workerId','role','category','complete']) {
    if (row[key] === null) invalid();
  }
  const summary = row.recordKind === 'summary';
  if (!row.sessionId || !row.sessionKind || !row.recordKind ||
      (!legacy && (!row.occurredAt || !row.outcome || row.retryCount === null)) ||
      (row.sessionKind === 'voice' ? row.controlSessionId !== null : row.sessionId !== row.controlSessionId) ||
      (summary && (row.executionOrigin !== null || row.counterBasis !== null)) ||
      (summary && (row.durationMs === null || Object.keys(money).some(key => row[key] !== null))) ||
      ['attemptCount','errorCount','actionCount'].some(key => (row[key] !== null) !== summary) ||
      (row.costDelta === null) !== (row.costCurrency === null) ||
      (row.costDelta === null) !== (row.costProvenance === null) ||
      (row.estimatedCostUsd !== null && !row.pricingVersion)) invalid();
  if (row.occurredAt) row.occurredAt = new Date(row.occurredAt as string);
  for (const key of ['costDelta','estimatedCostUsd']) {
    if (row[key] !== null) row[key] = String(row[key]);
  }
  return row as WindowsRow;
}
