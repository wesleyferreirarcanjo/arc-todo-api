import { ConflictException, Injectable } from '@nestjs/common';
import { isUUID } from 'class-validator';
import { randomUUID } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { ProjectAccessService } from '../projects/project-access.service';
import { GenerationAssetsService } from './assets.service';
import { diagramNodes } from './diagram-nodes';
import { GenerationInput, GenerationService } from './generation.service';
import { key, list, only, requireInput } from './plan';
import { resource } from './sources';
import { line, Scene, speechKey, Tutorial, validateScene, verifyOutput } from './tutorial-scenes';

export interface Input extends Tutorial {
  requestId: string;
  jobId: string;
  unitId: string;
  lease: string;
  product?: string;
  cursor?: string;
  tutorialId: string;
  revision: number;
  baseRevision: number;
  sceneIds?: string[];
  fields?: string[];
  format: string;
  formats: string[];
  sceneId: string;
  script: string;
  ref: string;
  manifest: string;
}
const formats = ['webm','mp4'];
const identity = ['tutorialId','revision'];
const lease = ['jobId','lease'];
const operations = new Map([
  ['list', ['product','locale','cursor']],
  ['get', [...identity,'sceneIds','fields','cursor']],
  ['generate', [...lease,'unitId','baseRevision','lesson','title','brand','locale','scenes','requestId']],
  ['retake', [...identity,'sceneId','script','requestId']],
  ['render', [...identity,'format','requestId']],
  ['poll', ['formats']],
  ['renew', lease], ['failed',lease], ['finish',[...lease,'manifest']],
]);
const summary = `SELECT t.id AS "tutorialId",t.product,t.locale,t.lesson,r.title,r.revision,r.ref,r.waiting,
  r.created_at AS "updatedAt" FROM tutorials t JOIN LATERAL (
    SELECT * FROM tutorial_revisions WHERE tutorial_id=t.id AND ($3::int IS NULL OR revision=$3)
    ORDER BY revision DESC LIMIT 1
  ) r ON true WHERE t.owner_id=$1 AND t.project_id=$2`;

@Injectable()
export class TutorialsService {
  constructor(private db: DataSource, private access: ProjectAccessService, private jobs: GenerationService,
              private assets: GenerationAssetsService) {}

  private async save(tx: EntityManager, owner: string, project: string, body: Input, retake?: string) {
    const {jobId, unitId, lease, baseRevision, lesson, title, locale, brand, scenes} = body;
    requireInput(key(lesson) && /^(architecture|intro|setup|administration|(?:workflow|technical)\.[\w.-]+)$/.test(lesson) &&
      line(title, 128) && key(locale) && line(brand, 40) && Number.isSafeInteger(baseRevision) && baseRevision >= 0 &&
      Array.isArray(scenes) && scenes.length > 0 && scenes.length <= 24);
    const job = await this.jobs.assertJob(tx, owner, project, jobId);
    const {product} = job.plan;
    await this.jobs.assertLease(tx, owner, project, jobId, unitId, lease);
    const [{id}] = await tx.query(`INSERT INTO tutorials VALUES($1,$2,$3,$4,$5,$6)
      ON CONFLICT(owner_id,project_id,product,locale,lesson) DO UPDATE SET lesson=excluded.lesson RETURNING id`,
      [randomUUID(), owner, project, product, locale, lesson]);
    const [previous] = await tx.query('SELECT * FROM tutorial_revisions WHERE tutorial_id=$1 ORDER BY revision DESC LIMIT 1',[id]);
    if ((previous?.revision ?? 0) !== baseRevision) throw new ConflictException('Refresh tutorial revision.');
    const ids = new Set<string>(), refs = new Set<string>(), pending: string[] = [];
    const prepared = [];
    for (const raw of scenes) {
      const s = {...raw};
      validateScene(s);
      requireInput(!ids.has(s.id));
      ids.add(s.id);
      const visual = await resource(tx, owner, project, s.visualRef);
      requireInput(visual?.product === product);
      const labels: string[] = [];
      if (s.nodes) {
        requireInput(visual.kind === 'diagram');
        const sources = await Promise.all(s.sourceRefs.filter(r => r.startsWith('source:') && visual.metadata.sourceRefs?.includes(r))
          .map(r => resource(tx, owner, project, r)));
        const diagram = sources.find(row => row?.kind === 'diagram' && row.product === product);
        requireInput(diagram);
        const nodes = await diagramNodes(tx, project, diagram.metadata.id, diagram.metadata.revision);
        for (const n of s.nodes) {
          requireInput(line(nodes[n.id], 100));
          labels.push(nodes[n.id]);
        }
      } else {
        requireInput(visual.kind === 'footage' && visual.metadata.eventId && s.endMs <= visual.metadata.durationMs);
      }
      const speech = speechKey(locale, s);
      if (s.voice?.consent && !s.audioRef && retake !== s.id) {
        const matches = await tx.query(`SELECT a.id FROM tutorial_narration n JOIN generation_resources a ON a.id=n.asset_id
          JOIN generation_jobs j ON a.job_id=j.id WHERE j.owner_id=$1 AND j.project_id=$2 AND j.plan->>'product'=$3
          AND n.speech_key=$4 AND a.state='ready' AND a.expires>now() ORDER BY a.created_at DESC LIMIT 1`,
          [owner, project, product, speech]);
        if (matches[0]) {
          const candidate = 'asset:' + matches[0].id;
          if ((await this.jobs.resolveRefs(tx, owner, project, product, [candidate])).has(candidate)) s.audioRef = candidate;
        }
      }
      if (s.audioRef) {
        const audio = await resource(tx, owner, project, s.audioRef);
        requireInput(audio?.kind === 'narration' && audio.product === product);
        await tx.query('INSERT INTO tutorial_narration VALUES($1,$2) ON CONFLICT DO NOTHING', [audio.id,speech]);
        const [bound] = await tx.query('SELECT speech_key FROM tutorial_narration WHERE asset_id=$1',[audio.id]);
        if (bound.speech_key !== speech) throw new ConflictException('Supply a new narration for the changed speech.');
        refs.add(s.audioRef);
      } else pending.push(s.id);
      refs.add(s.visualRef);
      s.sourceRefs.forEach(r => refs.add(r));
      prepared.push({...s, labels});
    }
    requireInput(!lesson.startsWith('workflow.') || scenes.some(s => !s.nodes));
    requireInput(!(lesson === 'architecture' || lesson.startsWith('technical.')) || scenes.some(s => s.nodes));
    const result = await this.assets.storeResult(tx, owner, project, jobId, unitId, lease, 'scene',
      {lesson, title, locale, brand, scenes: prepared}, [...refs]);
    const revision = baseRevision + 1;
    await tx.query('INSERT INTO tutorial_revisions(tutorial_id,revision,ref,title,waiting) VALUES($1,$2,$3,$4,$5)',
      [id,revision,result,title,pending.length]);
    return {tutorialId: id, revision, ref: result, pending};
  }

  private async read(tx: EntityManager, owner: string, project: string, id: string, revision: number) {
    requireInput(isUUID(id) && Number.isSafeInteger(revision) && revision > 0);
    const [row] = await tx.query(summary + ' AND t.id=$4', [owner,project,revision,id]);
    requireInput(row);
    const {data} = await this.assets.readResult(tx,owner,project,row.ref);
    const [source] = await tx.query('SELECT job_id FROM generation_resources WHERE id=$1',[row.ref.slice(7)]);
    return {...row, jobId:source.job_id, brand: data.brand, scenes: data.scenes as (Scene & {labels:string[]})[]};
  }

  async execute(owner: string, project: string, op: string, body: Input, file?: Express.Multer.File) {
    const allowed = operations.get(op);
    requireInput(allowed);
    only(body,allowed);
    await this.access.assertProjectAccess(owner,project);
    return this.db.transaction(async tx => {
      const call = (operation: string, args: object) =>
        this.jobs.execute(owner,project,operation,args as GenerationInput,tx) as Promise<{
          planDigest: string; jobId: string; lease: string; unitRevision: number;
        }>;
      const mutate = <T>(run: () => Promise<T>) => this.jobs.mutate(tx,owner,project,'tutorial_' + op,body,run);
      const {tutorialId, revision, format, jobId, lease, cursor = '0'} = body;
      requireInput(typeof cursor === 'string' && /^\d{1,6}$/.test(cursor));
      if (op === 'list') {
        requireInput((!body.product || key(body.product)) && (!body.locale || key(body.locale)));
        const rows = await tx.query(summary + ` AND ($4::text IS NULL OR t.product=$4) AND ($5::text IS NULL OR t.locale=$5)
          ORDER BY r.created_at DESC,t.id LIMIT 11 OFFSET $6`, [owner,project,null,body.product,body.locale,+cursor]);
        const items = rows.slice(0,10);
        for (const row of items) row.fresh = (await this.jobs.resolveRefs(tx,owner,project,row.product,[row.ref])).has(row.ref);
        return {items,next:rows.length > 10 ? String(+cursor + 10) : null};
      }
      if (op === 'generate') return mutate(() => this.save(tx,owner,project,body));
      if (op === 'get') {
        const data = await this.read(tx,owner,project,tutorialId,revision);
        const {fields = [], sceneIds} = body;
        requireInput(list(fields, f => ['script','voice','sources','visual'].includes(String(f))) &&
          (!sceneIds || list(sceneIds,key,24)));
        const selected = data.scenes.filter((s: Scene) => !sceneIds || sceneIds.includes(s.id));
        const renders = await tx.query(`SELECT job_id AS "jobId",format,result,manifest FROM tutorial_renders
          WHERE tutorial_id=$1 AND revision=$2`,[tutorialId,revision]);
        const scenes = selected.slice(+cursor,+cursor+5).map((s: Scene & {labels:string[]}) => ({
          id:s.id, chapterId:s.chapterId, audioRef:s.audioRef, status:s.audioRef ? 'ready' : 'waiting',
          script:fields.includes('script') ? s.script : undefined, voice:fields.includes('voice') ? s.voice : undefined,
          sourceRefs:fields.includes('sources') ? s.sourceRefs : undefined,
          ...(fields.includes('visual') && {visualRef:s.visualRef,startMs:s.startMs,endMs:s.endMs,focus:s.focus,
            nodes:s.nodes,labels:s.labels,pauseMs:s.pauseMs,redacted:s.redacted}),
        }));
        return {...data,renders,scenes,next:selected.length > +cursor+5 ? String(+cursor+5) : null};
      }
      if (op === 'render' || op === 'retake') return mutate(async () => {
        const data = await this.read(tx,owner,project,tutorialId,revision);
        await tx.query('SELECT id FROM tutorials WHERE id=$1 FOR UPDATE',[tutorialId]);
        if (op === 'render') {
          requireInput(formats.includes(format));
          if (data.waiting) return {blocked:'approved-narration-required'};
          const [existing] = await tx.query('SELECT job_id FROM tutorial_renders WHERE tutorial_id=$1 AND revision=$2 AND format=$3',
            [tutorialId,revision,format]);
          if (existing) return {jobId:existing.job_id};
          const [live] = await tx.query('SELECT 1 FROM tutorial_renderers WHERE owner_id=$1 AND project_id=$2 AND format=$3 AND expires>now()',
            [owner,project,format]);
          if (!live) return {blocked:'visible-project-renderer-required'};
        }
        const unitId = randomUUID();
        const graph = {product:data.product, sourceRefs:[data.ref], options:{renderer:'tutorial-browser'},
          scope:{units:[{unitId, outputContract:op === 'retake' ? 'scene' : format}]}};
        const {planDigest} = await call('plan',graph);
        const {jobId} = await call('start',{...graph,planDigest,requestId:randomUUID()});
        if (op === 'render') {
          await tx.query('INSERT INTO tutorial_renders(job_id,tutorial_id,revision,format) VALUES($1,$2,$3,$4)',
            [jobId,tutorialId,revision,format]);
          return {jobId};
        }
        const claim = await call('claim',{jobId,unitId,workerId:'editor',requestId:randomUUID()});
        const scenes = data.scenes.map(({labels,...s}: Scene & {labels:string[]}) => s);
        const changed = scenes.find((s: Scene) => s.id === body.sceneId);
        requireInput(changed);
        changed.script = body.script;
        delete changed.audioRef;
        const saved = await this.save(tx,owner,project,{...data,scenes,jobId,unitId,lease:claim.lease,baseRevision:revision},body.sceneId);
        await call('checkpoint',{jobId,unitId,lease:claim.lease,expectedRevision:claim.unitRevision,
          requestId:randomUUID(),state:'succeeded',resultRefs:[saved.ref]});
        return saved;
      });
      if (op === 'poll') {
        requireInput(list(body.formats,f => formats.includes(String(f)),2));
        for (const f of [...body.formats].sort()) await tx.query(`INSERT INTO tutorial_renderers VALUES($1,$2,$3,now()+interval '40 seconds')
          ON CONFLICT(owner_id,project_id,format) DO UPDATE SET expires=excluded.expires`,[owner,project,f]);
        const [row] = await tx.query(`SELECT r.*,u.unit_id,j.plan FROM tutorial_renders r JOIN generation_jobs j ON j.id=r.job_id
          JOIN generation_units u ON u.job_id=j.id WHERE j.owner_id=$1 AND j.project_id=$2 AND j.state='active'
          AND r.format=ANY($3) AND (u.state='pending' OR (u.state='leased' AND u.expires_at<=now()))
          ORDER BY j.created_at FOR UPDATE OF j SKIP LOCKED LIMIT 1`,[owner,project,body.formats]);
        if (!row) return {};
        const [source] = row.plan.sourceRefs;
        if (!(await this.jobs.resolveRefs(tx,owner,project,row.plan.product,[source])).has(source)) {
          // A revoked source must not strand later renders behind an unclaimable job.
          await tx.query("UPDATE generation_units SET state='blocked',revision=revision+1,lease=NULL,expires_at=NULL WHERE job_id=$1",
            [row.job_id]);
          await tx.query('UPDATE generation_jobs SET revision=revision+1 WHERE id=$1',[row.job_id]);
          return {};
        }
        const {lease} = await call('claim',{jobId:row.job_id,unitId:row.unit_id,workerId:'browser',requestId:randomUUID()});
        const data = await this.read(tx,owner,project,row.tutorial_id,row.revision);
        return {jobId:row.job_id,lease,format:row.format,brand:data.brand,locale:data.locale,scenes:data.scenes};
      }
      const job = await this.jobs.assertJob(tx,owner,project,jobId);
      const unitId = job.plan.scope.units[0].unitId;
      const unit = await this.jobs.assertLease(tx,owner,project,jobId,unitId,lease);
      const [row] = await tx.query('SELECT * FROM tutorial_renders WHERE job_id=$1',[jobId]);
      requireInput(row);
      if (op === 'renew') {
        await tx.query("UPDATE generation_units SET expires_at=clock_timestamp()+interval '5 minutes' WHERE job_id=$1",[jobId]);
        return {renewed:true};
      }
      const resultRefs: string[] = [];
      if (op === 'finish') {
        requireInput(typeof body.manifest === 'string' && body.manifest.length <= 2048);
        let manifest;
        try { manifest = JSON.parse(body.manifest); } catch { requireInput(false); }
        const data = await this.read(tx,owner,project,row.tutorial_id,row.revision);
        verifyOutput(file!,row.format,data.scenes,manifest);
        const result = await this.assets.store(tx,owner,project,jobId,unitId,lease,'video',file!.mimetype,file!.buffer,[data.ref]);
        resultRefs.push(result);
        await tx.query('UPDATE tutorial_renders SET result=$1,manifest=$2 WHERE job_id=$3',[result,manifest,jobId]);
      }
      return call('checkpoint',{jobId,unitId,lease,expectedRevision:unit.revision,requestId:randomUUID(),
        state:resultRefs.length ? 'succeeded' : 'failed',resultRefs});
    });
  }
}
