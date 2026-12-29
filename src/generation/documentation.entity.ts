import { ConflictException } from '@nestjs/common';
import { Column, Entity, PrimaryColumn } from 'typeorm';
import { digest, key, list, only, ref, requireInput } from './plan';

export interface Draft {
  topic: string;
  locale: string;
  audience: string;
  title: string;
  text: string;
  example: string;
  sourceRefs: string[];
  assetRefs: string[];
  figures: { ref: string; caption: string; diagramRef?: string; nodeIds?: string[];
    labels?: string[]; version?: string; image?: string }[];
  steps: { action: string; result: string; captureRef: string; image?: string; x?: number; y?: number }[];
}
export interface Chapter extends Draft {
  id: string;
  hashes: Record<string,string>;
  sources: string[];
  verifiedAt: string;
  status: 'draft' | 'approved' | 'rejected';
  human?: boolean;
}

@Entity('documentation_editions')
export class Edition {
  @PrimaryColumn('uuid', { name: 'owner_id' }) ownerId: string;
  @PrimaryColumn('uuid', { name: 'project_id' }) projectId: string;
  @PrimaryColumn('text') product: string;
  @PrimaryColumn('int') revision: number;
  @Column('jsonb') chapters: Chapter[];
  @Column('jsonb') originals: Record<string, Chapter>;
  @Column('text') operation: string;
}

export const topics: Record<string, string[]> = {
  user: ['purpose','glossary','roles','getting-started','features','journeys','troubleshooting','limitations'],
  owner: ['business-rules','expected-results'],
  developer: ['architecture','stack-rationale','data-flows','entities','integrations','api','mcp','security','install','configuration','deployment','operations'],
};
export const audience = (value: unknown) => key(value) && Object.prototype.hasOwnProperty.call(topics, String(value));
export const language = (value: unknown) => typeof value === 'string' && /^[a-z]{2,3}(-[A-Z]{2})?$/.test(value);
export const chapterId = (product: string, c: Pick<Draft,'topic'|'audience'|'locale'>) =>
  digest([product, c.topic, c.audience, c.locale]).slice(0,24);
export function checkRevision(actual: number, expected: number) {
  if (actual !== expected) throw new ConflictException({ message: 'Refresh the edition revision.', revision: actual });
}
export function prose(value: unknown, max: number) {
  requireInput(typeof value === 'string' && value.trim() && value.length <= max &&
    !/[\x00-\x08\x0b\x0c\x0e-\x1f]|(?:password|secret|token|api[_-]?key)\s*[:=]\s*\S|bearer\s+\S|BEGIN .*PRIVATE KEY/i.test(value));
}
export function validateDraft(c: Draft) {
  only(c, ['topic','locale','audience','title','text','example','sourceRefs','assetRefs','figures','steps']);
  requireInput(audience(c.audience) && key(c.topic) && language(c.locale) &&
    (!topics.developer.includes(c.topic) || c.audience === 'developer'));
  prose(c.title,160);
  prose(c.text,50000);
  prose(c.example,3000);
  requireInput(list(c.sourceRefs, r => ref(r) && /^(source|product):/.test(String(r)), 24) &&
    list(c.assetRefs, r => ref(r) && String(r).startsWith('asset:'), 12) &&
    Array.isArray(c.figures) && c.figures.length === c.assetRefs.length &&
    Array.isArray(c.steps) && c.steps.length <= 16);
  for (const f of c.figures) {
    only(f,['ref','caption','diagramRef','nodeIds']);
    prose(f.caption,400);
    requireInput(c.assetRefs.includes(f.ref) && (!f.diagramRef ? !f.nodeIds :
      c.sourceRefs.includes(f.diagramRef) && list(f.nodeIds, r => typeof r === 'string' && /^[\w-]{1,100}$/.test(r),50) && f.nodeIds.length));
  }
  requireInput(new Set(c.figures.map(f => f.ref)).size === c.assetRefs.length);
  for (const step of c.steps) {
    only(step,['captureRef','action','result']);
    prose(step.action,500);
    prose(step.result,1000);
    requireInput(c.sourceRefs.includes(step.captureRef));
  }
}

export function gaps(c: Chapter, current: Map<string,string>) {
  const missing = [...c.sourceRefs,...c.assetRefs].filter(r => !c.hashes[r] || current.get(r) !== c.hashes[r]);
  if (!c.sourceRefs.some(r => r.startsWith('product:'))) missing.push('Product source');
  if (c.topic === 'journeys' && !c.steps.length) missing.push('Recorded steps');
  if (['architecture','data-flows'].includes(c.topic) && !c.figures.some(f => f.version)) missing.push('Versioned diagram');
  return missing;
}
export function selectChapters(chapters: Chapter[], audiences: string[], locale: string) {
  requireInput(list(audiences, audience,3) && audiences.length && language(locale));
  const selected = chapters.filter(c => c.locale === locale && audiences.includes(c.audience));
  const approved = selected.filter(c => c.status === 'approved');
  requireInput(audiences.every(a => approved.some(c => c.audience === a)));
  return { approved, omitted: selected.filter(c => c.status !== 'approved').map(c => c.title) };
}
