import { ConflictException, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { ProjectAccessService } from '../projects/project-access.service';
import { GenerationAssetsService, MAX_BYTES } from './assets.service';
import { diagramNodes } from './diagram-nodes';
import { audience, Chapter, chapterId, checkRevision, Draft, Edition, gaps, language, prose,
  selectChapters, topics, validateDraft } from './documentation.entity';
import { GenerationJob, GenerationUnit } from './generation.entity';
import { GenerationService } from './generation.service';
import { checkLook, Look, renderPdf, renderer } from './pdf-render';
import { buildPlan, digest, key, list, only, ref, requireInput } from './plan';
import { resource, runContext } from './sources';

export interface DocumentInput {
  product: string;
  editionId: string;
  scope: Pick<Draft,'topic'|'audience'|'sourceRefs'>[];
  audiences: string[];
  locales: string[];
  locale: string;
  ids?: string[];
  fields?: string[];
  cursor?: string;
  requestId: string;
  revision: number;
  baseRevision: number;
  chapters: Draft[];
  jobId: string;
  unitId: string;
  lease: string;
  decision: string;
  id: string;
  title: string;
  text: string;
  example: string;
  look?: Look | null;
}

const write = ['editionId','revision','requestId'];
const allowed: Record<string,string[]> = {
  plan: ['product','scope','locales','audiences'],
  get: ['editionId','ids','fields','cursor','revision'],
  generate: ['editionId','jobId','unitId','lease','requestId','baseRevision','chapters'],
  review: [...write,'ids','decision'],
  edit: [...write,'id','text','title','example'],
  export: [...write,'locale','audiences','look'],
};
const refs = (chapters: Pick<Draft,'sourceRefs'|'assetRefs'>[]) => [...new Set(chapters.flatMap(c => [...c.sourceRefs, ...c.assetRefs]))];

@Injectable()
export class DocumentationService {
  constructor(private db: DataSource, private access: ProjectAccessService, private jobs: GenerationService,
              private assets: GenerationAssetsService) {}

  async execute(ownerId: string, projectId: string, operation: string, body: DocumentInput): Promise<unknown> {
    const project = await this.access.assertProjectAccess(ownerId, projectId);
    only(body, allowed[operation]);
    const product = operation === 'plan' ? body.product : body.editionId;
    requireInput(typeof product === 'string' && /^[a-z0-9-]{1,63}$/.test(product));
    const identity = { ownerId, projectId, product };
    return this.db.transaction(async tx => {
      const [map] = await tx.query('SELECT name,look FROM project_products WHERE project_id=$1 AND map_id=$2 FOR SHARE',
        [projectId, product]);
      requireInput(map);
      const reading = operation === 'get' || operation === 'plan';
      if (!reading) await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
        [['documentation',ownerId,projectId,product].join(':')]);
      if (operation === 'get' && body.revision !== undefined)
        requireInput(Number.isSafeInteger(body.revision) && body.revision > 0);
      const existing = await tx.findOne(Edition, {
        where: { ...identity, ...(operation === 'get' && body.revision && { revision: body.revision }) },
        order: { revision:'DESC' },
      });
      const edition: Edition = existing ?? { ...identity, revision:0, chapters:[], originals:{}, operation };
      const { revision, chapters, originals } = edition;
      const info = { editionId:product, revision };
      const resolve = (values: string[]) => this.jobs.resolveRefs(tx, ownerId, projectId, product, values);
      if (operation === 'plan') {
        const { audiences, locales } = body;
        requireInput(list(audiences,audience,3) && audiences.length && list(locales,language,8) && locales.length);
        const scope = body.scope ?? audiences.flatMap(a => topics[a].map(topic => ({ topic,audience:a,sourceRefs:[] })));
        requireInput(Array.isArray(scope) && scope.length && scope.length * locales.length <= 200);
        const outline = scope.flatMap(item => {
          only(item,['topic','audience','sourceRefs']);
          requireInput(key(item.topic) && audiences.includes(item.audience) &&
            (!topics.developer.includes(item.topic) || item.audience === 'developer') &&
            list(item.sourceRefs,ref,24));
          return locales.map(locale => {
            const id = chapterId(product,{ ...item, locale });
            const saved = chapters.find(c => c.id === id);
            return { ...item, locale, id, sourceRefs:item.sourceRefs.length ? item.sourceRefs : saved?.sourceRefs ?? [],
              assetRefs:saved?.assetRefs ?? [], saved };
          });
        });
        requireInput(new Set(outline.map(o => o.id)).size === outline.length);
        const current = await resolve(refs(outline));
        return { ...info, chapters:outline.map(({saved,...c}) => ({
          ...c, status:saved?.status ?? 'missing',
          gaps:saved ? gaps(saved,current) : [...(!c.sourceRefs.some(r => r.startsWith('product:')) ? ['Product source'] : []),
            ...c.sourceRefs.filter(r => !current.has(r))],
        })) };
      }
      if (body.ids !== undefined) requireInput(list(body.ids,key,20) && body.ids.length &&
        body.ids.every(id => chapters.some(c => c.id === id)));
      const selected = chapters.filter(c => !body.ids || body.ids.includes(c.id));
      if (operation === 'get') {
        const { cursor = '0', fields = [] } = body;
        requireInput(typeof cursor === 'string' && /^\d{1,4}$/.test(cursor) &&
          list(fields, f => ['body','original','images'].includes(String(f))) && (!body.revision || existing));
        const page = selected.slice(+cursor,+cursor + (fields.length ? 1 : 20));
        const current = await resolve(refs(page));
        const items = [];
        for (const c of page) {
          const missing = gaps(c,current);
          if (fields.includes('images') && !missing.length) await this.images(tx,edition,[c]);
          items.push({ id:c.id, title:c.title, topic:c.topic, audience:c.audience, locale:c.locale,
            status:missing.length ? 'needs-review' : c.status, gaps:missing,
            body:fields.includes('body') ? c : undefined,
            original:fields.includes('original') ? originals[c.id] : undefined });
        }
        return { ...info, items, next:+cursor + items.length < selected.length ? String(+cursor + items.length) : null };
      }
      return this.jobs.mutate(tx,ownerId,projectId,'documentation_' + operation,body,async () => {
        checkRevision(revision,operation === 'generate' ? body.baseRevision : body.revision);
        const resultRefs: string[] = [];
        if (operation === 'generate') {
          const { jobId,unitId,lease } = body;
          const job = await this.jobs.assertJob(tx,ownerId,projectId,jobId);
          requireInput(job.plan.product === product && Array.isArray(body.chapters) &&
            body.chapters.length > 0 && body.chapters.length <= 10);
          await this.jobs.assertLease(tx,ownerId,projectId,jobId,unitId,lease);
          const seen = new Set<string>();
          for (const input of body.chapters) {
            validateDraft(input);
            const id = chapterId(product,input);
            requireInput(!seen.has(id));
            seen.add(id);
            const old = chapters.find(c => c.id === id);
            if (old) originals[id] = structuredClone(old);
            const hashes = Object.fromEntries(await resolve(refs([input])));
            const chapter: Chapter = { ...input,id,hashes,status:'draft',sources:[],verifiedAt:new Date().toISOString().slice(0,10) };
            if (old?.human) Object.assign(chapter, { human:true, title:old.title,text:old.text,example:old.example });
            await this.proof(tx,edition,chapter);
            if (old) Object.assign(old,chapter);
            else chapters.push(chapter);
            resultRefs.push(await this.assets.storeResult(tx,ownerId,projectId,jobId,unitId,lease,
              'chapter',{ id,revision:revision+1,hash:digest(chapter) },Object.keys(hashes)));
          }
        } else if (operation === 'edit') {
          const chapter = chapters.find(c => c.id === body.id);
          requireInput(chapter);
          prose(body.title,160);
          prose(body.text,50000);
          prose(body.example,3000);
          originals[chapter.id] = structuredClone(chapter);
          Object.assign(chapter,{ title:body.title,text:body.text,example:body.example,status:'draft',human:true });
        } else if (operation === 'review') {
          requireInput(selected.length && ['approve','reject'].includes(body.decision));
          const current = await resolve(refs(selected));
          for (const c of selected) {
            if (body.decision === 'approve') {
              if (gaps(c,current).length) throw new ConflictException('Resolve missing or changed sources and images.');
              c.status = 'approved';
            } else c.status = 'rejected';
          }
        } else {
          const { approved,omitted } = selectChapters(chapters,body.audiences,body.locale);
          if (body.look !== undefined) {
            if (body.look) checkLook(body.look);
            await tx.query('UPDATE project_products SET look=$3 WHERE project_id=$1 AND map_id=$2',
              [projectId,product,body.look && JSON.stringify(body.look)]);
            map.look = body.look;
          }
          return this.export(tx,edition,approved,omitted,map,project.color);
        }
        requireInput(chapters.length <= 200 && Buffer.byteLength(JSON.stringify(chapters)) <= 4000000);
        await tx.insert(Edition, { ...identity, chapters, originals, revision:revision+1, operation });
        return { ...info, revision:revision+1, resultRefs };
      });
    });
  }

  private async proof(tx: EntityManager, edition: Edition, chapter: Chapter) {
    const { ownerId, projectId, product } = edition;
    for (const value of refs([chapter])) {
      if (!chapter.hashes[value]) continue;
      if (value.startsWith('product:')) {
        const [record] = await tx.query(`SELECT kind FROM project_product_records WHERE project_id=$1 AND map_id=$2 AND id=$3`,
          [projectId,product,value.slice(8)]);
        requireInput(chapter.audience === 'developer' || !['technical_concept','implementation'].includes(record.kind));
        chapter.sources.push(value);
        continue;
      }
      const row = await resource(tx, ownerId, projectId, value);
      requireInput(row?.product === product);
      const m = row.metadata;
      if (value.startsWith('asset:')) {
        const f = chapter.figures.find(f => f.ref === value)!;
        requireInput(['image/png','image/jpeg'].includes(m.mime) &&
          (m.purpose === 'diagram' ? f.diagramRef && m.sourceRefs?.includes(f.diagramRef) : !f.diagramRef && m.masked));
        continue;
      }
      requireInput(m.verification === 'verified' && ['code','okf','diagram','capture'].includes(m.kind));
      if (m.kind === 'code' || m.kind === 'okf') {
        requireInput(m.excerpt?.trim());
        chapter.sources.push(chapter.audience === 'developer' ? m.locator + '@' + m.revision : value);
      } else if (m.kind === 'diagram') {
        const nodes = await diagramNodes(tx,projectId,m.id,m.revision);
        for (const f of chapter.figures.filter(f => f.diagramRef === value)) {
          f.version = m.revision;
          f.labels = f.nodeIds!.map(id => {
            requireInput(nodes[id] && nodes[id].length <= 160);
            return nodes[id];
          });
        }
        chapter.sources.push(m.id + '@' + m.revision);
      } else {
        const run = await runContext(tx,ownerId,projectId,m.runId);
        requireInput(run?.state.branches.some(b => b.id === m.branchId && b.status === 'passed'));
        chapter.sources.push(value);
        for (const step of chapter.steps.filter(s => s.captureRef === value)) {
          const { point,viewport } = m.capture;
          if (point && viewport.width && viewport.height) {
            step.x = 100 * point.x / viewport.width;
            step.y = 100 * point.y / viewport.height;
            requireInput(step.x >= 0 && step.x <= 100 && step.y >= 0 && step.y <= 100);
          }
        }
      }
    }
    for (const step of chapter.steps) if (chapter.hashes[step.captureRef])
      requireInput((await resource(tx,ownerId,projectId,step.captureRef))?.kind === 'capture');
    for (const f of chapter.figures) if (f.diagramRef && chapter.hashes[f.diagramRef]) requireInput(f.version);
  }

  private async images(tx: EntityManager, edition: Edition, chapters: Chapter[]) {
    const {ownerId,projectId} = edition;
    let size = 0;
    const image = (bytes: Buffer, mime: string) => {
      requireInput((size += bytes.length) <= MAX_BYTES);
      return 'data:' + mime + ';base64,' + bytes.toString('base64');
    };
    for (const chapter of chapters) {
      for (const f of chapter.figures) {
        const {bytes,metadata} = await this.assets.read(tx,ownerId,projectId,f.ref);
        f.image = image(bytes,metadata.mime);
      }
      for (const step of chapter.steps)
        step.image = image(await this.assets.readFrame(tx,ownerId,projectId,step.captureRef,'before'),'image/png');
    }
  }

  private async export(tx: EntityManager, edition: Edition, chapters: Chapter[], omitted: string[],
                       { name,look }: { name: string; look: Look | null }, color: string) {
    const {ownerId,projectId,product} = edition;
    const current = await this.jobs.resolveRefs(tx,ownerId,projectId,product,refs(chapters));
    if (chapters.some(c => gaps(c,current).length)) throw new ConflictException('Review changed sources before exporting.');
    const locale = chapters[0].locale;
    const files = look ? await this.assets.designFiles(tx,projectId,
      [...new Set([look.display,look.body].flatMap(f => f ?? []))],[look.logo,look.shot].flatMap(id => id ?? [])) : [];
    const book = { name,color,locale,chapters,omitted,look };
    const unitId = 'pdf-' + digest({ book,renderer,files:files.map(f => f.id) });
    const [cached] = await tx.query(`SELECT j.id FROM generation_jobs j WHERE j.owner_id=$1 AND j.project_id=$2
      AND j.state='completed' AND j.plan->'scope'->'units'->0->>'unitId'=$3
      AND j.plan->>'product'=$4 ORDER BY j.created_at DESC LIMIT 1`,[ownerId,projectId,unitId,product]);
    if (cached) {
      const [pdf] = await tx.query(`SELECT id FROM generation_resources WHERE job_id=$1 AND kind='pdf'
        AND state='ready' AND expires>clock_timestamp() AND metadata->>'renderKey'=$2`,[cached.id,unitId]);
      if (pdf) return { jobId:cached.id,ref:'asset:' + pdf.id };
    }
    await this.images(tx,edition,chapters);
    const loaded = await Promise.all(files.map(async f => ({ id:f.id,font:f.font,data:await f.load() })));
    const bytes = await renderPdf({ ...book,files:loaded });
    const jobId = randomUUID(), lease = randomUUID();
    const plan = { product,sourceRefs:refs(chapters),scope:{ units:[{unitId,outputContract:'pdf'}] } };
    const [{fingerprint}] = buildPlan(plan,current,[]);
    await tx.insert(GenerationJob,{id:jobId,ownerId,projectId,plan,state:'active',revision:1});
    await tx.insert(GenerationUnit,{jobId,unitId,state:'leased',revision:1,attempts:1,fingerprint,lease,
      expiresAt:new Date(Date.now()+300000),dependsOn:[],resultHashes:{}});
    // An approved PDF is an immutable snapshot. Source changes invalidate future renders only.
    const value = await this.assets.store(tx,ownerId,projectId,jobId,unitId,lease,'pdf','application/pdf',bytes,[]);
    await tx.query(`UPDATE generation_resources SET metadata=metadata || jsonb_build_object('renderKey',$2::text)
      WHERE id=$1`,[value.slice(6),unitId]);
    const hashes = await this.jobs.resolveRefs(tx,ownerId,projectId,product,[value]);
    await tx.update(GenerationUnit,{jobId,unitId},{state:'succeeded',lease:null,expiresAt:null,resultHashes:Object.fromEntries(hashes)});
    await tx.update(GenerationJob,jobId,{state:'completed'});
    return {jobId,ref:value};
  }
}
