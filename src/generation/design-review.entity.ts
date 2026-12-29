import { Column, Entity, PrimaryColumn } from 'typeorm';
import type { AuditFinding } from './design-audit.service';

export interface Occurrence {
  findingId: string; auditId: string; path: string; state: string; width: number; height: number;
  theme: string; locale: string; persona: string; location: string; componentScope: boolean;
  owner: string; reference: string; facts: AuditFinding; suppressed?: boolean; evidenceIds: Record<string,string>;
}
@Entity('design_reviews')
export class DesignReview {
  @PrimaryColumn('uuid') task_id: string;
  @Column('uuid') project_id: string;
  @Column('text') identity: string;
  @Column('int') revision: number;
  @Column('jsonb') occurrences: Occurrence[];
  @Column('jsonb') history: { decision:string; scope:string; location:string; actor:string;
    revision:number; findingId:string; at:string; references:string[] }[];
}

export function reviewProjection(row: DesignReview, userId: string) {
  const own = row.occurrences.filter(o => o.owner === userId);
  const active = own.filter(o => !o.suppressed);
  const current = active.at(-1) ?? own.at(-1);
  if (!current) return {reviewOnly:true,revision:row.revision,occurrences:[]};
  const { findingId,auditId,facts,componentScope,evidenceIds } = current;
  const last = row.history.at(-1);
  return {reviewOnly:true, findingId,auditId,revision:row.revision,componentScope,evidenceIds,
    evidenceRefs:{overview:facts.overviewRef,crop:facts.cropRef,reference:facts.referenceRef},
    reviewFacts:facts,reviewDecision:last && {
      decision:last.decision,scope:last.scope,revision:last.revision,findingId:last.findingId,actor:last.actor,
    },
    occurrences:active.map(({facts,location,evidenceIds,owner,reference,...item}) => ({
      ...item,hasReference:!!facts.referenceRef,rationale:facts.rationale,uncertainty:facts.uncertainty,
    }))};
}
