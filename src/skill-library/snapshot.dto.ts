import { BadRequestException } from '@nestjs/common';
import { isISO8601, isUUID } from 'class-validator';

export const kinds = ['skill', 'server', 'tool'] as const;
export const agents = ['codex', 'claude', 'antigravity'] as const;
const modes = ['auto', 'manual', 'agent-only', 'off', 'missing', 'unverified'] as const;
export type Kind = typeof kinds[number];

export interface EntryDto {
  kind: Kind;
  sourceKey: string;
  name: string;
  provider: string;
  repository?: string;
  summary: string;
  tags: string[];
  usage?: string;
  instructions?: string;
  filePath?: string;
  excerpt?: boolean;
  links: { kind: Kind; sourceKey: string }[];
  agentModes: Record<typeof agents[number], typeof modes[number]>;
  revision: string;
}

export interface SnapshotDto {
  schemaVersion: 1;
  sourceId: string;
  revision: string;
  capturedAt: string;
  requestId?: string;
  partitions: { key: string; complete: boolean; entries: EntryDto[] }[];
}

export function requireValid(condition: unknown): asserts condition {
  if (!condition) throw new BadRequestException();
}

export function fields(value: unknown, keys: readonly string[]): asserts value is Record<string, unknown> {
  requireValid(value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).every(key => keys.includes(key)));
}

export function uuid(value: unknown): string {
  requireValid(typeof value === 'string' && isUUID(value));
  return value;
}

const secret = /(?:password|passwd|token|secret|api[-_]?key|authorization)["']?\s*[:=]\s*\S|bearer\s+[a-z\d._~-]+|(?:sk-|gh[pousr]_|github_pat_|AKIA|amt_)[a-z\d_-]{12,}|-----BEGIN [^-\n]*PRIVATE KEY-----|:\/\/[^/\s]+@/i;
const executable = /<\s*(?:script|iframe|embed|object|svg|link|style|meta)\b|<[^<>]*\son\w+\s*=|(?:javascript|vbscript|file)\s*:|data\s*:\s*(?:text\/|application\/|image\/svg)|^#!\s*\/|^\s*(?:powershell(?:\.exe)?\s+-|cmd(?:\.exe)?\s+\/c|(?:bash|sh)\s+-c|(?:curl|wget)\s+.*\|\s*(?:bash|sh)\b)|^\s*```(?:bash|sh|powershell|cmd|js|javascript|python)\b/im;
const absolutePath = /[a-z]:[\\/](?!\/)|\\\\|(?:^|[\s('"`=])(?:~?\/{1,2}|\\)[^\s/\\]|\.\.[\\/]/i;

function text(value: unknown, max: number, blank = false): asserts value is string {
  requireValid(typeof value === 'string' && value.length <= max && (blank || !!value.trim())
    && !/[\0\uD800-\uDFFF]/u.test(value) && !secret.test(value) && !executable.test(value) && !absolutePath.test(value));
}

function identity(key: Record<string, unknown>) {
  requireValid(kinds.some(kind => kind === key.kind));
  text(key.sourceKey, 256);
  requireValid(key.kind !== 'tool' || /^.+[:/].+$/.test(key.sourceKey));
}

function validateEntry(entry: unknown): asserts entry is EntryDto {
  fields(entry, ['kind', 'sourceKey', 'name', 'provider', 'repository', 'summary', 'tags',
    'usage', 'instructions', 'filePath', 'excerpt', 'links', 'agentModes', 'revision']);
  identity(entry);
  text(entry.name, 256);
  text(entry.provider, 256);
  text(entry.summary, 2048, true);
  text(entry.revision, 128);
  if ('repository' in entry) text(entry.repository, 512);
  if ('usage' in entry) text(entry.usage, 4096);
  if ('instructions' in entry) text(entry.instructions, 32768);
  if ('filePath' in entry) {
    text(entry.filePath, 512);
    requireValid(!/[:\\]|(?:^|\/)\.{1,2}(?:\/|$)|^\/|\/\//.test(entry.filePath));
  }
  if ('excerpt' in entry) requireValid(typeof entry.excerpt === 'boolean');
  requireValid(Array.isArray(entry.tags) && entry.tags.length <= 64);
  for (const tag of entry.tags) {
    text(tag, 64);
    requireValid(!tag.includes(',') && tag === tag.trim());
  }
  requireValid(new Set(entry.tags).size === entry.tags.length);
  const { agentModes } = entry;
  fields(agentModes, agents);
  for (const agent of agents) {
    requireValid(modes.some(mode => mode === agentModes[agent]));
  }
  requireValid(Array.isArray(entry.links) && entry.links.length <= 128);
  for (const link of entry.links) {
    fields(link, ['kind', 'sourceKey']);
    identity(link);
  }
}

export function validateSnapshot(value: unknown): asserts value is SnapshotDto {
  fields(value, ['schemaVersion', 'sourceId', 'revision', 'capturedAt', 'requestId', 'partitions']);
  requireValid(value.schemaVersion === 1);
  text(value.sourceId, 128);
  text(value.revision, 128);
  if ('requestId' in value) uuid(value.requestId);
  requireValid(typeof value.capturedAt === 'string' && value.capturedAt.length <= 40
    && isISO8601(value.capturedAt, { strict: true, strictSeparator: true })
    && /T.*(?:Z|[+-]\d\d:\d\d)$/.test(value.capturedAt) && Number.isFinite(Date.parse(value.capturedAt)));
  requireValid(Array.isArray(value.partitions) && value.partitions.length > 0 && value.partitions.length <= 128);
  const keys = new Set<string>();
  let count = 0;
  for (const partition of value.partitions) {
    fields(partition, ['key', 'complete', 'entries']);
    text(partition.key, 128);
    requireValid(!keys.has(partition.key) && typeof partition.complete === 'boolean'
      && Array.isArray(partition.entries));
    keys.add(partition.key);
    count += partition.entries.length;
    requireValid(count <= 5000);
    const ids = new Set<string>();
    for (const entry of partition.entries) {
      validateEntry(entry);
      const id = entry.kind + ':' + entry.sourceKey;
      requireValid(!ids.has(id));
      ids.add(id);
    }
  }
  requireValid(Buffer.byteLength(JSON.stringify(value)) <= 2 * 1024 * 1024);
}
