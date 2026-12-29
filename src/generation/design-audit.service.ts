import { Injectable, NotFoundException, StreamableFile } from '@nestjs/common';
import { isUUID } from 'class-validator';
import { createHash, randomUUID } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { ProjectAccessService } from '../projects/project-access.service';
import { GenerationAssetsService } from './assets.service';
import { GenerationService } from './generation.service';
import { GenerationJob, GenerationUnit } from './generation.entity';
import { buildPlan, digest, key, list, only, ref, requireInput } from './plan';
import { auditEnvironment, runContext } from './sources';
import { Bounds, measure, Probe, renderEvidence, routeStatus, Rule, safeText, validateBounds, verifyImage } from './audit-measurements';

interface Visit {
  path: string; state: string; width: number; sourceRef?: string; referenceRef?: string;
  probe?: Probe; rules?: Rule[]; gap?: string;
}
interface Scope {
  product: string; environmentId: string; origin: string; persona: string; theme: string; locale: string;
  paths: string[]; visits?: Visit[]; explore?: {nodes: {url: string; title?: string}[]; unexplored: string[]};
  reviewPolicy?: string;
}
interface Screen extends Pick<Scope, 'environmentId'|'origin'|'persona'|'theme'|'locale'> {
  path: string; state: string; width: number; height: number; imageWidth: number; imageHeight: number;
  sourceRef?: string; referenceRef?: string; referenceVersions: string[]; gaps: string[];
  reviewPolicy?: string; referenceDigest?: string; elements?: Probe['elements']; environmentHash: string; changed?: boolean;
}
interface Observation {
  elementKey: string; bounds: Bounds; category: string; rule: string; expected: string; observed: string;
  rationale: string; uncertainty: string; confidence: number;
}
export interface AuditFinding extends Observation {
  id: string; revision: number; kind: 'measured'|'suggested'; sourceRefs: string[];
  overviewRef: string; cropRef: string; referenceRef?: string;
}
interface Row {
  audit_id: string; unit_id: string; screen: Screen; findings: AuditFinding[]; status: string;
  fingerprint: string; hashes: Record<string,string>; expires: Date;
}
interface Start {
  scope: Scope; referenceVersions: string[]; viewports: {width: number; height: number}[]; requestId: string;
}
interface Observe {
  jobId: string; unitId: string; lease: string; requestId: string; observations: Observation[];
  vision?: 'reviewed' | 'unavailable' | 'inconclusive';
}
interface Query {
  auditId?: string; filters?: {status?: string; unitId?: string; kind?: string}; fields?: string[]; cursor?: string;
}
type Context = [EntityManager, string, string];

@Injectable()
export class DesignAuditService {
  constructor(private db: DataSource, private access: ProjectAccessService, private jobs: GenerationService,
              private assets: GenerationAssetsService) {}

  async approval(owner: string, project: string, body: {
    jobId: string; unitId: string; lease: string; environmentId: string; origin: string; persona: string; path: string;
  }) {
    only(body,['jobId','unitId','lease','environmentId','origin','persona','path']);
    const {origin,path,persona,environmentId} = body;
    requireInput(isUUID(environmentId) && key(persona) && typeof path === 'string' &&
      /^\/(?!\/)[\w./~-]{0,239}$/.test(path) && typeof origin === 'string' && URL.canParse(origin) &&
      new URL(origin).origin === origin && new URL(path,origin).href === origin + path &&
      (origin.startsWith('https://') || new URL(origin).hostname === '127.0.0.1'));
    await this.access.assertProjectAccess(owner,project);
    return this.db.transaction(async tx => {
      await this.jobs.assertLease(tx,owner,project,body.jobId,body.unitId,body.lease);
      const env = await auditEnvironment(tx,project,body);
      const pages = env.pages.filter(p => p.path === path);
      requireInput(env.policy.mode === 'all' && pages.length);
      return {origin,path,persona,mask:[...new Set(pages.flatMap(p => p.mask))],environmentHash:env.hash};
    });
  }

  private async image(ctx: Context, screen: Screen, reference = false) {
    const value = reference ? screen.referenceRef : screen.sourceRef;
    requireInput(value);
    if (value.startsWith('source:')) {
      const { kind, data } = await this.assets.readResult(...ctx, value);
      const capture = data.capture as Record<string, any>;
      requireInput(kind === 'capture' && capture?.masked && capture.persona === screen.persona &&
        capture.viewport.width === screen.width && capture.viewport.height === screen.height &&
        (!capture.locale || capture.locale === screen.locale) && (!capture.theme || capture.theme === screen.theme));
      const run = await runContext(...ctx, capture.runId);
      requireInput(run?.state.environment.id === screen.environmentId && run.allowed(screen.persona, screen.origin));
      return this.assets.readFrame(...ctx, value, 'after');
    }
    const { bytes, metadata } = await this.assets.read(...ctx, value);
    requireInput(metadata.purpose === 'screenshot' && metadata.masked);
    return bytes;
  }

  async start(owner: string, project: string, body: Start) {
    only(body, ['scope','viewports','referenceVersions','requestId']);
    const { scope, viewports, referenceVersions } = body;
    only(scope, ['product','environmentId','origin','persona','theme','locale','paths','visits','explore','reviewPolicy']);
    const { product, environmentId, origin, persona, theme, locale, visits = [], explore, reviewPolicy = 'default' } = scope;
    const pathOK = (p: unknown): p is string => typeof p === 'string' && /^\/(?!\/)[\w./~-]{0,239}$/.test(p) &&
      new URL(p, origin).href === origin + p;
    requireInput(isUUID(environmentId) && [product,persona,theme,locale,reviewPolicy].every(key) &&
      typeof origin === 'string' && /^https?:\/\//.test(origin) && URL.canParse(origin) && new URL(origin).origin === origin &&
      list(scope.paths, pathOK, 100) && list(referenceVersions, ref, 30) && Array.isArray(visits) && visits.length <= 50 &&
      Array.isArray(viewports) && viewports.length && viewports.length <= 8 &&
      new Set(viewports.map(v => v?.width)).size === viewports.length);
    for (const v of viewports) {
      only(v, ['width','height']);
      requireInput([v.width,v.height].every(n => Number.isSafeInteger(n) && n >= 100 && n <= 4096));
    }
    const inventory = new Map<string, {path:string; state:string}>();
    const add = (path: string, state = 'page') => {
      requireInput(pathOK(path) && key(state));
      inventory.set(JSON.stringify([path,state]), {path,state});
    };
    scope.paths.forEach(p => add(p));
    if (explore) {
      only(explore, ['nodes','unexplored']);
      requireInput(Array.isArray(explore.nodes) && Array.isArray(explore.unexplored) &&
        explore.nodes.length + explore.unexplored.length <= 100);
      for (const url of [...explore.nodes.map(n => n?.url), ...explore.unexplored]) {
        requireInput(typeof url === 'string' && url.startsWith(origin + '/'));
        add(url.slice(origin.length));
      }
    }
    for (const v of visits) {
      only(v, ['path','state','width','sourceRef','referenceRef','probe','rules','gap']);
      requireInput(viewports.some(p => p.width === v.width) && (!v.gap || key(v.gap)) &&
        [v.sourceRef,v.referenceRef].every(r => r === undefined || (ref(r) && /^(asset|source):/.test(r))) &&
        (!v.rules || (Array.isArray(v.rules) && v.rules.length <= 50)));
      add(v.path,v.state);
    }
    requireInput(inventory.size && inventory.size * viewports.length <= 200 &&
      new Set(visits.map(v => JSON.stringify([v.path,v.state,v.width]))).size === visits.length);
    await this.access.assertProjectAccess(owner, project);
    return this.db.transaction(tx => this.jobs.mutate(tx, owner, project, 'audit-start', body, async () => {
      const ctx: Context = [tx, owner, project];
      const env = await auditEnvironment(tx, project, scope);
      requireInput(env.pages.length && env.policy.mode === 'all');
      const allRefs = [...new Set([...referenceVersions, ...visits.flatMap(v => [v.sourceRef,v.referenceRef].filter(Boolean) as string[])])];
      const resolved = await this.jobs.resolveRefs(...ctx, product, allRefs);
      const auditId = randomUUID();
      const rows: Row[] = [];
      const units = [];
      const measured = new Map<string, ReturnType<typeof measure>>();
      for (const {path,state} of inventory.values()) for (const {width,height} of viewports) {
        const visit = visits.find(v => v.path === path && v.state === state && v.width === width);
        const { sourceRef, referenceRef, probe, rules = [], gap } = visit ?? {};
        let status: string = routeStatus(path, env.pages, !!sourceRef);
        if (status !== 'blocked' && gap) status = gap === 'skipped' ? 'skipped' : 'blocked';
        if (status === 'visited' && !resolved.has(sourceRef!)) status = 'blocked';
        const screen: Screen = { reviewPolicy,environmentId,origin,persona,theme,locale,path,state,width,height,
          imageWidth: width, imageHeight: height, environmentHash: env.hash, referenceVersions, gaps: [] };
        const unitId = 'audit.' + digest(screen);
        const expires = new Date(Date.now() + Math.min(30, env.policy.retentionDays) * 86400000);
        const hashes: Record<string,string> = {};
        if (status === 'visited') {
          screen.sourceRef = sourceRef;
          const bytes = await this.image(ctx, screen);
          if (probe) {
            requireInput(probe.viewport?.width === width && probe.viewport?.height === height &&
              probe.locale === locale && probe.sha256 === createHash('sha256').update(bytes).digest('hex') &&
              probe.width >= width && probe.height >= height);
            screen.imageWidth = probe.width;
            screen.imageHeight = probe.height;
            const inspected = structuredClone(probe);
            const flags = measure(inspected, rules);
            measured.set(unitId, flags.slice(0, 12));
            if (flags.length > 12) screen.gaps.push('finding-limit');
            screen.elements = probe.elements;
            screen.gaps.push(...new Set(inspected.gaps));
          } else screen.gaps.push('missing-inspection');
          verifyImage(bytes, screen.imageWidth, screen.imageHeight);
          if (referenceRef && referenceRef !== sourceRef && resolved.has(referenceRef)) {
            screen.referenceRef = referenceRef;
            const reference = await this.image(ctx, screen, true);
            if (reference.length < 24 || reference.readUInt32BE(16) !== screen.imageWidth ||
                reference.readUInt32BE(20) !== screen.imageHeight) {
              delete screen.referenceRef;
              screen.gaps.push('reference-size');
            } else {
              verifyImage(reference, screen.imageWidth, screen.imageHeight);
              screen.referenceDigest = createHash('sha256').update(reference).digest('hex');
              screen.changed = !bytes.equals(reference);
            }
          } else screen.gaps.push('missing-reference');
          if (referenceVersions.some(r => !resolved.has(r))) screen.gaps.push('missing-dependency');
          for (const r of [sourceRef,screen.referenceRef,...referenceVersions])
            if (r && resolved.has(r)) hashes[r] = resolved.get(r)!;
          if (screen.gaps.includes('missing-dependency')) measured.set(unitId, (measured.get(unitId) ?? []).filter(f => f.rule.startsWith('layout.')));
        } else screen.gaps.push(gap || status);
        const fingerprint = digest({screen,hashes,rules,reviewPolicy,probe,version:1});
        const row: Row = { audit_id:auditId, unit_id:unitId, screen, findings:[], status, fingerprint, hashes, expires };
        if (status === 'visited') {
          const [cache]: Row[] = await tx.query(`SELECT s.* FROM design_audit_screens s JOIN generation_jobs j ON j.id=s.audit_id
            WHERE j.owner_id=$1 AND j.project_id=$2 AND s.fingerprint=$3 AND s.status='reviewed'
            AND s.expires>now() ORDER BY j.created_at DESC LIMIT 1`, [owner,project,fingerprint]);
          if (cache && await this.live(ctx, cache, product)) {
            row.status = 'reviewed';
            row.expires = cache.expires;
            row.findings = cache.findings.map(f => ({...f,id:randomUUID()}));
          }
        }
        rows.push(row);
        units.push({unitId,outputContract:'design-audit',inputRefs:Object.keys(hashes),dependsOn:[],
          options:{ruleVersion:fingerprint}});
      }
      const plan = {product,scope:{units},sourceRefs:[...new Set(units.flatMap(u => u.inputRefs))]};
      const planned = buildPlan(plan,resolved,[]);
      const pending = rows.some(r => r.status === 'visited');
      await tx.insert(GenerationJob,{id:auditId,ownerId:owner,projectId:project,plan,revision:1,
        state:pending ? 'active' : 'completed'});
      for (const row of rows) {
        const {unit_id:unitId,status,screen} = row;
        const flags = measured.get(unitId) ?? [];
        const lease = status === 'visited' && flags.length ? randomUUID() : null;
        await tx.insert(GenerationUnit,{jobId:auditId,unitId,dependsOn:[],revision:1,attempts:0,
          fingerprint:planned.find(p => p.unitId === unitId)!.fingerprint,
          state:lease ? 'leased' : status === 'visited' ? 'pending' : status === 'reviewed' ? 'succeeded' : 'blocked',
          resultHashes:status === 'reviewed' ? row.hashes : {}, lease,
          expiresAt:lease ? new Date(Date.now()+300000) : null});
        if (lease) {
          await this.annotate(ctx,row,lease,flags.map(f => ({...f,confidence:1,uncertainty:'Local browser measurement'})), 'measured');
          await tx.update(GenerationUnit,{jobId:auditId,unitId},{state:'pending',lease:null,expiresAt:null});
        }
        await tx.query(`INSERT INTO design_audit_screens(audit_id,unit_id,screen,findings,status,fingerprint,hashes,expires,source_id)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,[auditId,unitId,screen,JSON.stringify(row.findings),row.status,
          row.fingerprint,row.hashes,row.expires,screen.sourceRef?.split(':')[1] ?? null]);
      }
      return {jobId:auditId,auditId,queued:rows.filter(r => r.status === 'visited').length,
        reused:rows.filter(r => r.status === 'reviewed').length};
    }));
  }

  private async live(ctx: Context, row: Row, product: string) {
    const [tx,,project] = ctx;
    if (row.expires.getTime() <= Date.now() ||
        (await auditEnvironment(tx,project,row.screen)).hash !== row.screen.environmentHash) return false;
    const refs = [...Object.keys(row.hashes), ...row.findings.flatMap(f => [f.overviewRef,f.cropRef])];
    const current = await this.jobs.resolveRefs(...ctx,product,refs);
    return refs.every(r => current.has(r) && (!row.hashes[r] || current.get(r) === row.hashes[r]));
  }

  private async annotate(ctx: Context, row: Row, lease: string, observations: Observation[], kind: AuditFinding['kind']) {
    if (!observations.length) return;
    const { screen, audit_id, unit_id } = row;
    const image = verifyImage(await this.image(ctx, screen), screen.imageWidth, screen.imageHeight);
    const sourceRefs = Object.keys(row.hashes);
    for (const o of observations) {
      only(o,['elementKey','bounds','category','rule','expected','observed','rationale','uncertainty','confidence']);
      validateBounds(o.bounds);
      requireInput(key(o.elementKey) && key(o.category) && key(o.rule) && Number.isFinite(o.confidence) &&
        o.confidence >= 0 && o.confidence <= 1 && [o.expected,o.observed,o.rationale,o.uncertainty].every(v => safeText(v)));
      const el = screen.elements?.find(e => e.elementKey === o.elementKey);
      requireInput(!el || digest(el.bounds) === digest(o.bounds));
      const { overview, crop } = renderEvidence(image,o.bounds);
      const overviewRef = await this.assets.store(...ctx,audit_id,unit_id,lease,'annotated','image/png',overview,sourceRefs);
      const cropRef = await this.assets.store(...ctx,audit_id,unit_id,lease,'crop','image/png',crop,sourceRefs);
      // The transfer API must enforce the same live approvals and expiry as this viewer.
      const { environmentId, origin, persona, environmentHash } = screen;
      await ctx[0].query(`UPDATE generation_resources SET expires=least(expires,$2),
        metadata=metadata || $3::jsonb WHERE id=ANY($1::uuid[])`,
        [[overviewRef.slice(6),cropRef.slice(6)],row.expires,{auditScope:{environmentId,origin,persona,environmentHash}}]);
      row.findings.push({...o,kind,id:randomUUID(),revision:1,sourceRefs,overviewRef,cropRef,referenceRef:screen.referenceRef});
    }
  }

  async observe(owner: string, project: string, body: Observe) {
    only(body,['jobId','unitId','lease','requestId','observations','vision']);
    const { jobId, unitId, lease, observations, vision = 'reviewed' } = body;
    requireInput(isUUID(jobId) && key(unitId) && isUUID(lease) && Array.isArray(observations) && observations.length <= 12 &&
      ['reviewed','inconclusive','unavailable'].includes(vision) && (vision !== 'unavailable' || !observations.length));
    await this.access.assertProjectAccess(owner,project);
    return this.db.transaction(tx => this.jobs.mutate(tx,owner,project,'audit-observe',body,async () => {
      const ctx: Context = [tx,owner,project];
      const job = await this.jobs.assertJob(...ctx,jobId);
      const unit = await this.jobs.assertLease(...ctx,jobId,unitId,lease);
      const [row]: Row[] = await tx.query('SELECT * FROM design_audit_screens WHERE audit_id=$1 AND unit_id=$2 FOR UPDATE',[jobId,unitId]);
      requireInput(row?.status === 'visited' && await this.live(ctx,row,job.plan.product));
      await this.annotate(ctx,row,lease,observations,'suggested');
      if (vision !== 'reviewed') row.screen.gaps.push('vision-' + vision);
      const status = vision === 'reviewed' && row.screen.referenceRef &&
        !row.screen.gaps.includes('missing-dependency') ? 'reviewed' : 'unresolved';
      const result = await this.assets.storeResult(...ctx,jobId,unitId,lease,'audit',
        {status,findingIds:row.findings.map(f => f.id)},Object.keys(row.hashes));
      const hashes = await this.jobs.resolveRefs(...ctx,job.plan.product,[result]);
      requireInput(hashes.has(result));
      await tx.query('UPDATE design_audit_screens SET findings=$3, screen=$4, status=$5 WHERE audit_id=$1 AND unit_id=$2',
        [jobId,unitId,JSON.stringify(row.findings),row.screen,status]);
      await tx.update(GenerationUnit,{jobId,unitId},{state:'succeeded',revision:unit.revision+1,lease:null,workerId:null,
        expiresAt:null,resultHashes:Object.fromEntries(hashes)});
      const [{ pending }] = await tx.query(`SELECT EXISTS(SELECT FROM design_audit_screens
        WHERE audit_id=$1 AND status='visited') pending`,[jobId]);
      await tx.update(GenerationJob,jobId,{revision:job.revision+1,state:pending ? 'active' : 'completed'});
      return {status,findingIds:row.findings.map(f => f.id)};
    }));
  }

  async finding(tx: EntityManager, owner: string, project: string, findingId: string) {
    requireInput(isUUID(findingId));
    await this.access.assertProjectAccess(owner,project);
    const [row]: (Row & {product:string})[] = await tx.query(`SELECT s.*,j.plan->>'product' product
      FROM design_audit_screens s JOIN generation_jobs j ON j.id=s.audit_id
      WHERE j.owner_id=$1 AND j.project_id=$2 AND s.findings @> $3::jsonb FOR SHARE OF s`,
      [owner,project,JSON.stringify([{id:findingId}])]);
    if (!row || !await this.live([tx,owner,project],row,row.product)) throw new NotFoundException('Evidence unavailable.');
    return {auditId:row.audit_id,unitId:row.unit_id,screen:row.screen,finding:row.findings.find(f => f.id === findingId)!};
  }

  async verifyCorrection(tx: EntityManager, owner: string, project: string, findingId: string) {
    const ctx: Context = [tx,owner,project];
    const {screen,finding} = await this.finding(...ctx,findingId);
    requireInput(screen.elements?.some(el => el.elementKey === finding.elementKey) &&
      !screen.gaps.some(g => ['missing-dependency','vision-inconclusive','reference-size'].includes(g)));
    // Existence in the resource catalog does not prove the private bytes are still readable.
    await this.assets.read(...ctx,finding.overviewRef);
    await this.assets.read(...ctx,finding.cropRef);
    if (finding.referenceRef) await this.image(ctx,screen,true);
  }

  async findings(owner: string, project: string, body: Query) {
    only(body,['auditId','filters','fields','cursor']);
    const {filters = {},fields = [],cursor = '0'} = body;
    only(filters,['unitId','status','kind']);
    requireInput(Object.values(filters).every(key) && list(fields,v => ['elements','styles'].includes(String(v))) &&
      typeof cursor === 'string' && /^\d{1,4}$/.test(cursor) && (!body.auditId || isUUID(body.auditId)));
    await this.access.assertProjectAccess(owner,project);
    return this.db.transaction(async tx => {
      const ctx: Context = [tx,owner,project];
      const [job] = await tx.query(`SELECT j.id,j.plan->>'product' product FROM generation_jobs j
        WHERE owner_id=$1 AND project_id=$2 AND ($3::uuid IS NULL OR j.id=$3)
        AND EXISTS(SELECT FROM design_audit_screens s WHERE s.audit_id=j.id)
        ORDER BY created_at DESC LIMIT 1`,[owner,project,body.auditId ?? null]);
      if (!job) return {auditId:null,coverage:[],findings:[],next:null};
      const detailed = fields.includes('elements');
      if (detailed) requireInput(filters.unitId);
      const rows: Row[] = await tx.query(`SELECT * FROM design_audit_screens WHERE audit_id=$1
        AND ($2::text IS NULL OR unit_id=$2) AND ($3::text IS NULL OR status=$3)
        ORDER BY screen->>'path',screen->>'state',(screen->>'width')::int LIMIT 6 OFFSET $4`,
        [job.id,filters.unitId ?? null,filters.status ?? null,detailed ? 0 : Number(cursor)]);
      const coverage = [], findings = [];
      let next = rows.length > 5 ? String(+cursor+5) : null;
      for (const row of rows.slice(0,5)) {
        const {elements,environmentHash,...screen} = row.screen;
        const active = await this.live(ctx,row,job.product);
        if (active && detailed && elements && elements.length > +cursor + 10) next = String(+cursor + 10);
        coverage.push({...screen,unitId:row.unit_id,status:active ? row.status : 'blocked',
          gaps:active ? screen.gaps : ['expired-or-changed'],
          elements:active && detailed ? elements?.slice(+cursor,+cursor+10).map(({styles,...el}) =>
            fields.includes('styles') ? {...el,styles} : el) : undefined});
        if (active && !detailed) findings.push(...row.findings.filter(f => !filters.kind || f.kind === filters.kind)
          .map(f => ({...f,unitId:row.unit_id})));
      }
      return {auditId:job.id,coverage,findings,next};
    });
  }

  async evidence(owner: string, project: string, auditId: string, findingId: string, view: string) {
    requireInput(isUUID(auditId) && ['overview','crop','reference'].includes(view));
    await this.access.assertProjectAccess(owner,project);
    return this.db.transaction(async tx => {
      const ctx: Context = [tx,owner,project];
      let bytes;
      if (findingId.startsWith('audit.')) {
        const job = await this.jobs.assertJob(...ctx,auditId);
        const [row]: Row[] = await tx.query('SELECT * FROM design_audit_screens WHERE audit_id=$1 AND unit_id=$2',[auditId,findingId]);
        requireInput(row && view !== 'crop' && await this.live(ctx,row,job.plan.product));
        bytes = await this.image(ctx,row.screen,view === 'reference');
      } else {
        const hit = await this.finding(...ctx,findingId);
        requireInput(hit.auditId === auditId);
        bytes = view === 'reference' ? await this.image(ctx,hit.screen,true) :
          (await this.assets.read(...ctx,view === 'crop' ? hit.finding.cropRef : hit.finding.overviewRef)).bytes;
      }
      return new StreamableFile(bytes,{type:'image/png',disposition:'inline'});
    });
  }
}
