import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';

export const keys = ['modelPolicy', 'locale', 'persona', 'theme', 'renderer', 'ruleVersion'] as const;
type Options = Partial<Record<typeof keys[number], string>>;
export interface UnitSpec {
  unitId: string;
  outputContract: string;
  inputRefs?: string[];
  dependsOn?: string[];
  options?: Options;
  approval?: string;
  effectKey?: string;
  estimatedTokens?: number;
}
export interface PlanInput {
  product: string;
  scope: { units: UnitSpec[] };
  sourceRefs: string[];
  options?: Options;
}
interface Previous {
  unitId: string;
  fingerprint: string;
  state: string;
  resultHashes: Record<string, string>;
}
export interface Planned {
  unitId: string;
  fingerprint: string;
  reason: 'reusable' | 'blocked' | 'new' | 'changed';
  detail: string;
  resultHashes: Record<string, string>;
}

export function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value, (_, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v)).digest('hex');
}

export function requireInput(valid: unknown): asserts valid {
  if (!valid) throw new BadRequestException('Invalid generation input.');
}
export const key = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(v);
export const ref = (v: unknown) => typeof v === 'string' && /^[a-z]+:[A-Za-z0-9_.-]{1,128}$/.test(v);
export const list = (v: unknown, valid: (s: unknown) => boolean, max = 1000): v is string[] =>
  Array.isArray(v) && v.length <= max && new Set(v).size === v.length && v.every(valid);
export function only(v: unknown, allowed: readonly string[]) {
  requireInput(v && typeof v === 'object' && !Array.isArray(v) &&
    Object.keys(v).every(k => allowed.includes(k)));
}
function options(v: Options = {}) {
  only(v, keys);
  requireInput(Object.values(v).every(key));
  return v;
}

export function normalize(input: PlanInput) {
  const { product, scope, sourceRefs } = input;
  only(scope, ['units']);
  requireInput(key(product) && list(sourceRefs, ref) && Array.isArray(scope.units) &&
    scope.units.length > 0 && scope.units.length <= 1000 && Buffer.byteLength(JSON.stringify(input)) <= 2_000_000);
  let links = 0;
  const units = scope.units.map(u => {
    only(u, ['unitId', 'outputContract', 'dependsOn', 'inputRefs', 'options', 'approval', 'estimatedTokens', 'effectKey']);
    const { dependsOn = [], inputRefs = sourceRefs, estimatedTokens: estimate } = u;
    requireInput((links += inputRefs?.length ?? 0) <= 25000 && key(u.unitId) && key(u.outputContract) && list(dependsOn, key, 100) &&
      list(inputRefs, ref) && inputRefs.every(r => sourceRefs.includes(r)) &&
      (u.approval === undefined || key(u.approval)) && (u.effectKey === undefined || key(u.effectKey)) &&
      (estimate === undefined || (Number.isSafeInteger(estimate) && estimate >= 0 && estimate <= 1e9)));
    return { ...u, dependsOn: [...dependsOn].sort(), inputRefs: [...inputRefs].sort(), options: options(u.options) };
  }).sort((a, b) => a.unitId.localeCompare(b.unitId, 'en'));
  requireInput(new Set(units.map(u => u.unitId)).size === units.length);
  return { product, scope: { units }, sourceRefs: [...sourceRefs].sort(), options: options(input.options) };
}

export function buildPlan(input: PlanInput, refs: Map<string, string>, previous: Previous[]): Planned[] {
  const { product, scope, options } = normalize(input);
  const specs = new Map(scope.units.map(u => [u.unitId, u]));
  const old = new Map(previous.map(u => [u.unitId, u]));
  const done = new Map<string, Planned>();
  function visit(unitId: string): Planned {
    const seen = done.get(unitId);
    if (seen) return seen;
    const u = specs.get(unitId);
    const blocked: Planned = { unitId, reason: 'blocked', detail: u ? 'cycle' : 'missing dependency',
      fingerprint: '', resultHashes: {} };
    done.set(unitId, blocked);
    if (!u) return blocked;
    const deps = u.dependsOn.map(visit);
    const fingerprint = digest({ product, unitId, contract: u.outputContract, effectKey: u.effectKey,
      options: { ...options, ...u.options }, inputs: u.inputRefs.map(r => [r, refs.get(r)]),
      dependencies: deps.map(d => [d.unitId, d.fingerprint]) });
    const prior = old.get(unitId);
    const stale = deps.find(d => d.reason === 'blocked');
    const problem = stale ? stale.detail : u.inputRefs.some(r => !refs.get(r)) ? 'unverified source'
      : u.approval && u.approval !== fingerprint ? 'approval required' : '';
    const reason = problem ? 'blocked' : !prior ? 'new'
      : prior.fingerprint !== fingerprint || prior.state !== 'succeeded' ||
        deps.some(d => d.reason !== 'reusable') || !Object.keys(prior.resultHashes).length ||
        Object.entries(prior.resultHashes).some(([r, hash]) => refs.get(r) !== hash)
        ? 'changed' : 'reusable';
    const result = { unitId, fingerprint, reason, detail: problem ||
      (reason === 'changed' ? 'inputs or outputs changed' : reason),
      resultHashes: reason === 'reusable' ? prior!.resultHashes : {} } as Planned;
    done.set(unitId, result);
    return result;
  }
  return scope.units.map(u => visit(u.unitId));
}
