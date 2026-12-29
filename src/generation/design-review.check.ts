import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { DesignReview1790902133000 } from '../migrations/1790902133000-DesignReview';
import { reviewProjection } from './design-review.entity';
import { DesignReviewService } from './design-review.service';
import { GenerationService } from './generation.service';

const { withCluster } = require('../../scripts/pg-cluster');

withCluster(async (options: any) => {
  const db = await new DataSource(options).initialize();
  try {
    await db.query(`CREATE TABLE tasks(id uuid PRIMARY KEY,metadata jsonb);
      CREATE TABLE generation_requests(owner_id uuid,project_id uuid,request_id text,operation text,digest text,result jsonb);
      CREATE TABLE generation_jobs(id uuid PRIMARY KEY,owner_id uuid,project_id uuid,state text,plan jsonb);
      CREATE TABLE design_audit_screens(audit_id uuid,screen jsonb,findings jsonb,hashes jsonb);`);
    const runner = db.createQueryRunner();
    await new DesignReview1790902133000().up(runner);
    await runner.release();
    const owner = randomUUID(), project = randomUUID(), auditId = randomUUID();
    let access = true, live = true;
    const reviews = new DesignReviewService(db, {
      assertProjectAccess: async () => { assert(access); return { organizationId: randomUUID() }; },
    } as any, GenerationService.prototype, {
      finding: async () => { assert(live); },
      verifyCorrection: async () => { throw new Error('Missing private bytes'); },
    } as any, {
      insertTask: async (tx: any,_a: string,_b: string,_c: string,dto: any) => {
        assert.equal(dto.category,'design');
        assert.match(dto.planCodeDescription,/STOP/);
        const id = randomUUID();
        await tx.query("INSERT INTO tasks VALUES ($1,'{}')",[id]);
        return {saved:{id}};
      },
    } as any);
    await db.query("INSERT INTO generation_jobs VALUES ($1,$2,$3,'completed','{}')",[auditId,owner,project]);
    const findingIds: string[] = [];
    for (let i=0; i<42; i++) {
      const id = randomUUID(), elementKey = i === 40 ? 'Cancel' : 'Save';
      findingIds.push(id);
      const screen = { path:'/p'+i, state:'open', width:360, height:800, referenceVersions:[],
        elements:[{elementKey,variant:i===41?'compact':'primary',role:'button'}] };
      await db.query("INSERT INTO design_audit_screens VALUES ($1,$2,$3,'{}')",[auditId,screen,
        JSON.stringify([{id,elementKey,category:'color',rule:'text',observed:'grey',expected:'black',overviewRef:'asset:a',cropRef:'asset:b'}])]);
    }
    const create = () => reviews.create(owner,project,{auditId,findingIds,requestId:randomUUID()});
    await Promise.all([create(),create()]);
    assert.equal((await db.query('SELECT * FROM tasks')).length,3);
    const [row] = await db.query('SELECT * FROM design_reviews ORDER BY jsonb_array_length(occurrences) DESC');
    assert.equal(row.occurrences.length,40);
    const input = {findingId:findingIds[0],expectedRevision:row.revision,requestId:randomUUID(),scope:'occurrence',decision:'ignore_occurrence'};
    await assert.rejects(reviews.review(owner,project,{...input,decision:'approve_correction'}),/Missing private bytes/);
    await reviews.review(owner,project,input);
    await assert.rejects(reviews.review(owner,project,{...input,requestId:randomUUID()}));
    const [after] = await db.query('SELECT * FROM design_reviews WHERE task_id=$1',[row.task_id]);
    assert.equal(after.occurrences.filter((o:any) => !o.suppressed).length,39);
    assert.equal(reviewProjection(after,randomUUID()).findingId,undefined);
    assert.equal(reviewProjection(after,owner).occurrences.length,39);
    const repeat = async (referenceDigest:string) => {
      const id = randomUUID();
      await db.query(`INSERT INTO design_audit_screens SELECT audit_id,screen || $2::jsonb,
        jsonb_set(findings,'{0,id}',to_jsonb($3::text)),hashes FROM design_audit_screens
        WHERE findings->0->>'id'=$1`,[findingIds[0],{referenceDigest},id]);
      return reviews.create(owner,project,{auditId,findingIds:[id],requestId:randomUUID()});
    };
    assert.equal((await repeat('missing')).suppressed,1);
    assert.equal((await repeat('changed')).linked,1);
    const [current] = await db.query('SELECT * FROM design_reviews WHERE task_id=$1',[row.task_id]);
    live = false;
    await assert.rejects(reviews.review(owner,project,{...input,findingId:findingIds[1],expectedRevision:current.revision,requestId:randomUUID()}));
    access = false;
    await assert.rejects(create());
  } finally { await db.destroy(); }
}).catch((error: Error) => { console.error(error); process.exitCode = 1; });
