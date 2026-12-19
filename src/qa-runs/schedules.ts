import { BadRequestException, HttpException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { isUUID } from 'class-validator';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { DataSource } from 'typeorm';
import { ProjectAccessService } from '../projects/project-access.service';
import { preflight, Recipe } from '../qa-worker/recipe';
import { WorkflowRevisions } from '../workflows/revisions';
import { QaEnvironment } from './environment.entity';
import { QaEnvironments } from './qa-permissions.module';
import { RunState, Start, validate } from './run-state';
import { Runner } from './runner';

type Selection = {
  environmentRef: string;
  revisionRefs: string[];
  personas: string[];
  cadence: 'once' | 'daily' | 'weekly';
  timeZone: string;
  origin: string;
};
type Row = {
  id: string;
  projectId: string;
  ownerId: string;
  selection: Selection;
  nextDueAt: Date;
  enabled: boolean;
};
const columns = 's.id,s.project_id AS "projectId",s.owner_id AS "ownerId",s.selection,s.next_due_at AS "nextDueAt",s.enabled';
const enabled = () => process.env.QA_SCHEDULES_ENABLED === 'true';

function request(projectId: string, userId: string, selection: Selection): Start {
  const { environmentRef, revisionRefs, personas } = selection;
  return { projectId, userId, environmentRef, revisionRefs, personas, strategy: 'strict',
    browser: 'remote', mode: 'offline', supervision: 'autonomous' };
}

function requireValid(ok: unknown, message: string): asserts ok {
  if (!ok) throw new BadRequestException(message);
}

@Injectable()
export class Schedules {
  constructor(
    private db: DataSource,
    private runner: Runner,
    private access: ProjectAccessService,
    private environments: QaEnvironments,
    private revisions: WorkflowRevisions,
  ) {}

  private timer?: NodeJS.Timeout;
  onModuleInit() {
    if (!enabled()) return;
    this.timer = setInterval(() => {
      void this.tick().catch(() => Logger.error('Schedule dispatch failed', Schedules.name));
    }, 15000);
    this.timer.unref();
  }
  onModuleDestroy() {
    clearInterval(this.timer);
  }

  private async recipes(): Promise<Recipe[]> {
    try {
      const data = JSON.parse(await readFile('/config/recipes.json', 'utf8'));
      if (Array.isArray(data)) return data;
    } catch {
      Logger.warn('Schedule recipes unavailable', Schedules.name);
    }
    throw new BadRequestException('Review the mounted worker recipes.');
  }

  private async check(selection: Selection, env: QaEnvironment, revisions: RunState['revision'][]) {
    const { origin, personas, environmentRef } = selection;
    requireValid(env.kind === 'test' && env.id === environmentRef && env.origins[0] === origin &&
      !!origin && env.deployedBuild?.trim(), 'Check the approved test origin and deployed build.');
    const recipes = await this.recipes();
    for (const revision of revisions) {
      requireValid(revision && revision.projectId === env.projectId &&
        revision.draft.environmentRef === environmentRef && !revision.draft.steps.some(s => s.requiresAi),
        'Select a reviewed offline revision for this environment.');
      for (const persona of personas) {
        const matches = recipes.filter(r => r?.projectId === env.projectId && r.environmentId === env.id &&
          r.origin === origin && r.revisionId === revision.id && r.persona === persona &&
          r.setupRef === revision.draft.setupRef);
        requireValid(matches.length === 1 && preflight(matches[0], revision.draft.steps),
          'Review the recipe for the pinned revision and persona.');
        const grants = env.grants.filter(g => g.origin === origin && g.workflowId === revision.workflowId &&
          g.accountId === persona).flatMap(g => g.operations);
        requireValid(grants.includes('navigate') && Object.values(matches[0].steps).every(a =>
          (!['click', 'fill', 'select', 'check'].includes(a.action) || grants.includes('submit')) &&
          (!a.effect || grants.includes(a.effect.operation))), 'Review the test account permissions.');
      }
    }
  }

  async overview(projectId: string, ownerId: string, environmentRef?: string) {
    const schedules = await this.list(projectId, ownerId);
    const admin = await this.access.isAdmin(ownerId);
    let origin: string | undefined;
    if (admin && environmentRef) {
      try {
        const env = await this.environments.resolve(projectId, ownerId, environmentRef);
        if (env.kind === 'test' && env.deployedBuild?.trim()) origin = env.origins[0];
      } catch (error) {
        if (!(error instanceof NotFoundException)) throw error;
      }
    }
    return { schedules, admin, enabled: enabled(), origin };
  }

  async list(projectId: string, ownerId: string, id?: string) {
    await this.access.assertProjectAccess(ownerId, projectId);
    const rows: (Row & {lastDueAt: Date | null; outcomes: string[]; runIds: string[]; reason: string | null; active: boolean})[] =
      await this.db.query(`SELECT ${columns}, o.due_at AS "lastDueAt",o.reason,
        COALESCE(o.run_ids,'{}') AS "runIds",
        ARRAY(SELECT DISTINCT b->>'status' FROM qa_runs r,
          jsonb_array_elements(r.state->'branches') b WHERE r.id=ANY(o.run_ids)) AS outcomes,
        EXISTS (SELECT FROM qa_runs r WHERE r.id=ANY(o.run_ids) AND r.active) AS active
        FROM qa_schedules s LEFT JOIN LATERAL (
          SELECT * FROM qa_schedule_occurrences WHERE schedule_id=s.id ORDER BY due_at DESC LIMIT 1
        ) o ON true
        WHERE s.project_id=$1 AND s.owner_id=$2 AND ($3::uuid IS NULL OR s.id=$3)
        ORDER BY s.next_due_at,s.id`, [projectId, ownerId, id ?? null]);
    return rows.map(({ selection, active, ...row }) => ({
      ...row, ...selection,
      status: !enabled() ? 'disabled' : active ? 'active' : row.reason ? 'blocked' :
        !row.nextDueAt ? 'disabled' : row.enabled ? 'queued' : 'paused',
    }));
  }

  async create(projectId: string, ownerId: string, input: unknown) {
    await this.access.assertProjectAccess(ownerId, projectId);
    await this.access.assertAdmin(ownerId);
    const data = input as Selection & { enabled: boolean; nextDueAt: string };
    requireValid(data && Array.isArray(data.revisionRefs) && data.revisionRefs.length <= 50 &&
      isUUID(data.environmentRef) && typeof data.enabled === 'boolean' &&
      ['once','daily','weekly'].includes(data.cadence) && typeof data.timeZone === 'string' &&
      typeof data.nextDueAt === 'string' && /Z$/.test(data.nextDueAt) && Date.parse(data.nextDueAt) > Date.now(),
      'Check the selected revisions, time zone and future execution time.');
    requireValid(!data.enabled || enabled(), 'Scheduling is disabled.');
    validate(request(projectId, ownerId, data), 'schedule');
    requireValid(new Set(data.personas).size === data.personas.length, 'Select each persona once.');
    const { environmentRef, revisionRefs, personas, cadence, timeZone, nextDueAt } = data;
    const zone = await this.db.query('SELECT FROM pg_timezone_names WHERE name=$1', [timeZone]);
    requireValid(zone.length, 'Choose a valid time zone.');
    const env = await this.environments.resolve(projectId, ownerId, environmentRef);
    const selection = { environmentRef, revisionRefs, personas, cadence, timeZone, origin: env.origins[0] };
    await this.check(selection, env, await this.revisions.resolve(projectId, ownerId, revisionRefs));
    const id = randomUUID();
    await this.db.query(`INSERT INTO qa_schedules(id,project_id,owner_id,selection,anchor,next_due_at,enabled)
      VALUES ($1,$2,$3,$4,$5,$5,$6)`, [id,projectId,ownerId,selection,new Date(nextDueAt),data.enabled]);
    return (await this.list(projectId,ownerId,id))[0];
  }

  async update(projectId: string, ownerId: string, id: string, input: unknown) {
    await this.access.assertProjectAccess(ownerId, projectId);
    await this.access.assertAdmin(ownerId);
    const value = (input as {enabled?: boolean})?.enabled;
    requireValid(isUUID(id) && typeof value === 'boolean' && Object.keys(input as object).length === 1,
      'Choose pause or resume.');
    requireValid(!value || enabled(), 'Scheduling is disabled.');
    const [, count] = await this.db.query(`UPDATE qa_schedules SET enabled=$4
      WHERE project_id=$1 AND owner_id=$2 AND id=$3 AND next_due_at IS NOT NULL`,
      [projectId,ownerId,id,value]);
    if (!count) throw new NotFoundException();
    return (await this.list(projectId,ownerId,id))[0];
  }

  async tick() {
    if (!enabled()) return;
    for (let i = 0; i < 20; i++) {
      const found = await this.db.transaction(async tx => {
        const [row]: Row[] = await tx.query(`SELECT ${columns} FROM qa_schedules s
          WHERE enabled AND next_due_at <= now() ORDER BY next_due_at,id LIMIT 1 FOR UPDATE SKIP LOCKED`);
        if (!row) return false;
        const { id, projectId, ownerId, nextDueAt, selection } = row;
        const { cadence, timeZone } = selection;
        let runIds: string[] = [];
        let reason: string | null = null;
        try {
          await this.access.assertAdmin(ownerId);
          runIds = await this.runner.start(request(projectId,ownerId,selection),
            'schedule:' + id + ':' + nextDueAt.toISOString(), undefined,
            { tx, check: (env, revisions) => this.check(selection, env, revisions) });
        } catch (error) {
          if (!(error instanceof HttpException) || error.getStatus() >= 500) throw error;
          reason = error.getStatus() === 403 ? 'Owner access revoked.' :
            error.getStatus() === 404 ? 'Pinned revision or environment unavailable.' : error.message;
        }
        await tx.query(`INSERT INTO qa_schedule_occurrences(schedule_id,due_at,run_ids,reason)
          VALUES ($1,$2,$3,$4)`, [id,nextDueAt,runIds,reason]);
        // Anchor the wall clock in the named zone. Skip missed intervals without accumulating DST drift.
        await tx.query(`UPDATE qa_schedules s SET enabled=$2, next_due_at=CASE WHEN $2 THEN (
          SELECT min((day + (s.anchor AT TIME ZONE $3)::time) AT TIME ZONE $3)
          FROM (SELECT (now() AT TIME ZONE $3)::date + i AS day FROM generate_series(0,8) i) days
          WHERE (day - (s.anchor AT TIME ZONE $3)::date) % $4 = 0
            AND day > (s.next_due_at AT TIME ZONE $3)::date
            AND ((day + (s.anchor AT TIME ZONE $3)::time) AT TIME ZONE $3) > now()
        ) END WHERE id=$1`, [id,cadence !== 'once',timeZone,cadence === 'weekly' ? 7 : 1]);
        return true;
      });
      if (!found) break;
    }
  }
}
