import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import { isUUID } from 'class-validator';
import { randomUUID } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { ProjectAccessService } from '../projects/project-access.service';
import { recordingDraft } from './import';
import { isDeepStrictEqual } from 'node:util';
import { portableDraft, readTests } from './test-manifest';
import { WorkflowRevisions } from './revisions';
import { parseTestEnvironment, type TestEnvironmentInput } from './test-environment';

import type { QaEnvironment } from '../qa-runs/environment.entity';
import { buildGraph } from './screen-graph';
import { WorkflowDraft, WorkflowRevision } from './workflow.entity';
import { Visit } from './coverage';

export interface Summary {
  lastResult?: string;
  lastRunId?: string;
  workflowId: string;
  revisionId: string;
  revision: number;
  publishedRevision: number | null;
  name: string;
  module: string;
  changed: string;
}

export interface LibraryEntry {
  workflowId: string;
  revisionId: string | null;
  revision: number;
  publishedRevision: number | null;
  name: string | null;
  module: string | null;
  changed: string | null;
  projects: { id: string; name: string; organizationId: string }[];
}

function projectIdList(value: unknown): string[] {
  if (
    !Array.isArray(value) ||
    value.length > 100 ||
    !value.every((id) => typeof id === 'string' && isUUID(id)) ||
    new Set(value).size !== value.length
  )
    throw new BadRequestException('Invalid project list');
  return value;
}

// Last result is the caller's newest run of the revision, so the library can filter and page by it.
const results = ['running', 'failed', 'passed', 'blocked', 'none'];
export const library = (result: string) => `WITH library AS (
 SELECT w.id AS "workflowId", r.id AS "revisionId", r.revision,
 w.published_revision AS "publishedRevision",
 CAST(r.created_at AS TEXT) AS changed, r.draft->>'journey' AS name, r.draft->>'module' AS module,
 run.id AS "lastRunId", run.result AS "lastResult"
 FROM workflows w JOIN workflow_projects p ON p.workflow_id=w.id AND p.project_id=$1
 JOIN workflow_revisions r ON w.id=r.workflow_id AND w.latest_revision=r.revision
 LEFT JOIN LATERAL (
  SELECT id, CASE WHEN active THEN 'running'
   WHEN s @> '["failed"]' THEN 'failed'
   WHEN jsonb_array_length(s) > 0 AND NOT s @? '$[*] ? (@ != "passed")' THEN 'passed'
   ELSE 'blocked' END AS result
  -- A negative control passes only when it fails exactly as pinned.
  FROM (SELECT q.id, q.active, (SELECT coalesce(jsonb_agg(CASE b->>'verdict'
    WHEN 'matched' THEN 'passed' WHEN 'unexpected-pass' THEN 'failed' ELSE b->>'status' END), '[]')
    FROM jsonb_array_elements(q.state->'branches') b) AS s
   FROM qa_runs q WHERE q.project_id=$1 AND q.user_id=$3
   AND q.state->'revision'->>'id'=CAST(r.id AS TEXT)
   ORDER BY q.created_at DESC, q.id DESC LIMIT 1) latest
 ) run ON true
 WHERE TRUE
 ${result === 'none' ? 'AND run.id IS NULL' : result ? `AND run.result='${result}'` : ''}
 AND (lower(r.draft->>'journey') LIKE lower($2) ESCAPE '!'
 OR lower(CAST(r.draft->'steps' AS TEXT)) LIKE lower($2) ESCAPE '!'
 OR lower(CAST(r.draft->'screens' AS TEXT)) LIKE lower($2) ESCAPE '!'
 OR lower(r.draft->>'module') LIKE lower($2) ESCAPE '!')
)`;

@Injectable()
export class WorkflowsService {
  constructor(
    private readonly db: DataSource,
    private readonly access: ProjectAccessService,
    private readonly revisions: WorkflowRevisions,
  ) {}

  async discoverTests(project: string, commit: string, user: string) {
    await this.access.assertProjectAccess(user, project);
    const tests = await readTests(this.revisions.repositories, project, commit);
    return tests.map(({ journeyId, draft }) => ({ journeyId, intent: draft.journey }));
  }

  async previewTest(project: string, workflowId: string, revision: number, user: string) {
    await this.access.assertProjectAccess(user, project);
    if ((await this.revisions.repositories?.approved(project))?.projectId !== project)
      throw new ForbiddenException('No approved test repository');
    const row = await this.revisions.getRevision(project, workflowId, revision, user);
    return { version: 1, projectId: project, workflowId, revision, draft: portableDraft(row.draft) };
  }

  async importTest(project: string, commit: string, journeyId: string, user: string) {
    await this.revisions.assertOwner(user);
    return this.pinnedTest(project, commit, journeyId, user, true);
  }

  async resolveTest(project: string, commit: string, journeyId: string, user: string) {
    return this.pinnedTest(project, commit, journeyId, user, false);
  }

  private async pinnedTest(project: string, commit: string, journeyId: string, user: string, save: boolean) {
    await this.access.assertProjectAccess(user, project);
    const tests = await readTests(this.revisions.repositories, project, commit);
    const test = tests.find(t => t.journeyId === journeyId);
    if (!test) throw new NotFoundException('Unknown test journey');
    const { workflowId, draft, repository, dependencies } = test;
    const revision = await this.db.transaction(async manager => {
      // Serialize retries, including the first insert where no workflow row exists yet.
      await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [workflowId]);
      const prefix = 'git-test:' + workflowId + ':';
      const rows: { revision: number; source: string }[] = await manager.query(
        `SELECT r.revision,r.draft->>'provenance' AS source
         FROM workflow_revisions r WHERE workflow_id=$1 ORDER BY revision DESC`, [workflowId]);
      if (rows.some(row => !row.source?.startsWith(prefix)))
        throw new ConflictException('Local workflow draft conflicts with Git test');
      const prior = rows.find(row => row.source.startsWith(prefix + commit + ':'));
      if (prior) {
        const linked = await manager.query(
          'SELECT 1 FROM workflow_projects WHERE project_id=$1 AND workflow_id=$2', [project, workflowId]);
        if (!linked.length) throw new NotFoundException('Test workflow is not linked');
        const row = await manager.findOneByOrFail(WorkflowRevision, { workflowId, revision: prior.revision });
        if (!isDeepStrictEqual(row.draft, draft)) throw new ConflictException('Inconsistent test import');
        row.projectId = project;
        return row;
      }
      if (!save) throw new NotFoundException('Test commit not imported');
      return this.revisions.write(manager, project, workflowId, rows[0]?.revision ?? 0, draft, user, true);
    });
    return { revision, dependencies, repository, commit, journeyId };
  }

  async listWorkflows(
    projectId: string,
    query = '',
    module = '',
    cursor: string | undefined,
    limit = 50,
    userId: string,
    order = 'name',
    result = '',
  ) {
    if (
      typeof query !== 'string' ||
      typeof module !== 'string' ||
      !['name', 'recent'].includes(order) ||
      !['', ...results].includes(result) ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 100
    )
      throw new BadRequestException('Invalid workflow filters');
    const scope = JSON.stringify([projectId, query, module, order, result]);
    const recent = order === 'recent';
    const filtered = library(result);
    const args = [
      projectId,
      '%' + query.replace(/[!%_]/g, '!$&') + '%',
      userId,
    ];
    const page: (string | number)[] = [...args, module, limit + 1];
    if (cursor != null) {
      try {
        const [key, name, id] = JSON.parse(
          Buffer.from(cursor, 'base64url').toString(),
        );
        if (key !== scope || typeof name !== 'string' || !isUUID(id))
          throw new Error();
        page.push(name, id);
      } catch {
        throw new BadRequestException('Invalid workflow cursor');
      }
    }
    await this.access.assertProjectAccess(userId, projectId);
    const summaries: Summary[] = await this.db.query(
      filtered +
        `
      SELECT * FROM library WHERE ($4='' OR module=$4)
      ${cursor != null ? (recent ? 'AND (changed,"workflowId") < ($6,$7)' : 'AND (name,"workflowId") > ($6,$7)') : ''}
      ORDER BY ${recent ? 'changed DESC,"workflowId" DESC' : 'name,"workflowId"'} LIMIT $5`,
      page,
    );
    const moduleCounts: { module: string; count: number }[] =
      await this.db.query(
        filtered +
          ' SELECT module,CAST(count(*) AS INTEGER) AS count FROM library GROUP BY module ORDER BY module',
        args,
      );
    let nextCursor: string | null = null;
    if (summaries.length > limit) {
      summaries.pop();
      const last = summaries[limit - 1];
      nextCursor = Buffer.from(
        JSON.stringify([
          scope,
          recent ? last.changed : last.name,
          last.workflowId,
        ]),
      ).toString('base64url');
    }
    return { summaries, moduleCounts, nextCursor };
  }

  async readMap(
    projectId: string,
    userId: string,
    filters: Record<string, string>,
  ) {
    const { workflowId, revision, cursor, buildRef, stateId, runId, zoom } =
      filters;
    if (
      Object.values(filters).some((value) => typeof value !== 'string') ||
      [workflowId, cursor, runId].some(
        (value) => value !== undefined && !isUUID(value),
      ) ||
      (revision !== undefined &&
        (!workflowId || !/^[1-9]\d{0,8}$/.test(revision))) ||
      (stateId !== undefined && !/^[a-f0-9]{64}$/.test(stateId))
    )
      throw new BadRequestException('Invalid map filters');
    await this.access.assertProjectAccess(userId, projectId);
    const revisions: (WorkflowRevision & Partial<Pick<QaEnvironment, 'origins' | 'grants'>>)[] = await this.db.query(
      `
      SELECT r.id,p.project_id AS "projectId",r.workflow_id AS "workflowId",r.revision,r.draft,env.origins,env.grants
      FROM workflows w JOIN workflow_projects p ON p.workflow_id=w.id AND p.project_id=$1
      JOIN workflow_revisions r ON w.id=r.workflow_id
      LEFT JOIN qa_environments env ON env.project_id=p.project_id AND env.id::text=r.draft->>'environmentRef'
      WHERE ($2::uuid IS NULL OR w.id=$2) AND ($3::uuid IS NULL OR w.id>$3)
      AND r.revision=coalesce($4::integer,w.latest_revision)
      ORDER BY w.id LIMIT 51`,
      [projectId, workflowId ?? null, cursor ?? null, revision ?? null],
    );
    const nextCursor = revisions.length > 50 ? revisions[49].workflowId : null;
    revisions.splice(50);
    const rows: {
      runId: string;
      revisionId: string;
      environment: string;
      buildRef: string;
      seq: number;
      data: Visit;
    }[] =
      revisions.length && zoom !== 'groups'
        ? await this.db.query(
            `
       SELECT q.id AS "runId", q.state->'revision'->>'id' AS "revisionId",
       q.state->'environment'->>'id' AS environment,q.state->'environment'->>'deployedBuild' AS "buildRef",
       env.deployed_build AS "currentBuild",e.seq,e.data FROM qa_runs q JOIN qa_run_events e ON e.run_id=q.id
       LEFT JOIN qa_environments env ON env.project_id=q.project_id AND env.id::text=q.state->'environment'->>'id'
       WHERE q.project_id=$1 AND q.user_id=$2 AND q.state->'revision'->>'id'=ANY($3::text[])
       AND ($4::uuid IS NULL OR q.id=$4) ORDER BY q.created_at,q.id,e.seq`,
            [projectId, userId, revisions.map((r) => r.id), runId ?? null],
          )
        : [];
    const graph = buildGraph(
      projectId,
      revisions,
      rows.map(({ data, seq, ...run }) => ({
        ...data,
        ...run,
        projectId,
        order: seq,
      })),
      buildRef,
    );
    // Shared graph nodes may span revisions. Only expose a link in a scoped map.
    const scope = revisions[0];
    if (workflowId && scope && Array.isArray(scope.grants)) {
      for (const grant of scope.grants) {
        const page = grant?.preview;
        if (!page || page.userId !== userId || page.revisionId !== scope.id ||
            grant.workflowId !== scope.workflowId || !Array.isArray(grant.operations) ||
            !grant.operations.includes('navigate') || !Array.isArray(scope.origins) ||
            !scope.origins.includes(grant.origin) || typeof page.href !== 'string' ||
            !URL.canParse(page.href)) continue;
        const url = new URL(page.href);
        if (url.protocol !== 'https:' || url.origin !== grant.origin || url.username ||
            url.password || url.search || url.hash || url.href !== page.href) continue;
        const state = graph.states.find(s => s.id === page.stateId);
        if (state) state.approvedPage = url.href;
      }
    }
    if (zoom === 'groups')
      return { groups: graph.groups, states: [], edges: [], nextCursor };
    return {
      ...graph,
      states: stateId
        ? graph.states.filter((state) => state.id === stateId)
        : graph.states,
      visits: runId ? graph.visits : undefined,
      nextCursor,
    };
  }

  async importRecording(
    projectId: string,
    sourceId: string,
    revision: number,
    sanitizedWorkflowV1: unknown,
    userId: string,
  ) {
    await this.access.assertProjectAccess(userId, projectId);
    const { draftId, draft } = recordingDraft(
      projectId,
      sourceId,
      revision,
      sanitizedWorkflowV1,
    );
    try {
      await this.revisions.saveRevision(projectId, draftId, 0, draft, userId);
    } catch (error) {
      if (!(error instanceof ConflictException)) throw error;
      const first = await this.revisions.getRevision(
        projectId,
        draftId,
        1,
        userId,
      );
      if (first.draft.provenance !== draft.provenance) throw error;
    }
    return { draftId };
  }

  /**
   * One entry per workflow. Links are filtered to projects the caller can open;
   * standalone workflows and link management belong to the library owner only.
   */
  // ponytail: unpaged; add a (name, id) cursor like listWorkflows once libraries outgrow one response.
  async library(userId: string, workflowId?: string) {
    const canManage = await this.revisions.isOwner(userId);
    const visible = new Map(
      (await this.access.listAccessibleProjects(userId)).map((p) => [
        p.id,
        { id: p.id, name: p.name, organizationId: p.organizationId },
      ]),
    );
    const rows: (Omit<LibraryEntry, 'projects'> & { projectIds: string[] })[] =
      await this.db.query(
        `SELECT w.id AS "workflowId", r.id AS "revisionId", w.latest_revision AS revision,
         w.published_revision AS "publishedRevision", r.draft->>'journey' AS name,
         r.draft->>'module' AS module, CAST(r.created_at AS TEXT) AS changed,
         coalesce(array_agg(p.project_id::text) FILTER (WHERE p.project_id=ANY($1::uuid[])), '{}') AS "projectIds"
         FROM workflows w
         LEFT JOIN workflow_revisions r ON r.workflow_id=w.id AND r.revision=w.latest_revision
         LEFT JOIN workflow_projects p ON p.workflow_id=w.id
         WHERE ($3::uuid IS NULL OR w.id=$3)
         GROUP BY w.id, r.id
         HAVING $2 OR bool_or(p.project_id=ANY($1::uuid[]))
         ORDER BY lower(r.draft->>'journey'), w.id`,
        [[...visible.keys()], canManage, workflowId ?? null],
      );
    const workflows: LibraryEntry[] = rows.map(({ projectIds, ...row }) => ({
      ...row,
      projects: projectIds
        .map((id) => visible.get(id)!)
        .sort((a, b) => a.name.localeCompare(b.name)),
    }));
    return { workflows, canManage };
  }

  async getWorkflow(userId: string, workflowId: string) {
    const { workflows, canManage } = await this.library(userId, workflowId);
    if (!canManage || !workflows.length)
      throw new NotFoundException('Workflow not found');
    return workflows[0];
  }

  private async assertProjects(manager: EntityManager, ids: string[]) {
    const found: unknown[] = ids.length
      ? await manager.query(
          'SELECT id FROM projects WHERE id=ANY($1::uuid[]) FOR KEY SHARE',
          [ids],
        )
      : [];
    if (found.length !== ids.length)
      throw new BadRequestException('Unknown project');
  }

  private async link(manager: EntityManager, workflowId: string, ids: string[]) {
    await manager.query('DELETE FROM workflow_projects WHERE workflow_id=$1', [
      workflowId,
    ]);
    if (ids.length)
      await manager.query(
        'INSERT INTO workflow_projects (workflow_id, project_id) SELECT $1, unnest($2::uuid[])',
        [workflowId, ids],
      );
  }

  async createWorkflow(
    userId: string,
    draft: WorkflowDraft,
    projectIds: unknown = [],
  ) {
    await this.revisions.assertOwner(userId);
    const ids = projectIdList(projectIds);
    const workflowId = randomUUID();
    await this.db.transaction(async (manager) => {
      await this.assertProjects(manager, ids);
      await this.revisions.write(manager, null, workflowId, 0, draft, userId);
      await this.link(manager, workflowId, ids);
    });
    return this.getWorkflow(userId, workflowId);
  }

  /** Atomically replaces every link. Unlinking never deletes the workflow. */
  async replaceLinks(userId: string, workflowId: string, projectIds: unknown) {
    await this.revisions.assertOwner(userId);
    const ids = projectIdList(projectIds);
    await this.db.transaction(async (manager) => {
      const found: unknown[] = await manager.query(
        'SELECT id FROM workflows WHERE id=$1 FOR UPDATE',
        [workflowId],
      );
      if (!found.length) throw new NotFoundException('Workflow not found');
      await this.assertProjects(manager, ids);
      await this.link(manager, workflowId, ids);
    });
    return this.getWorkflow(userId, workflowId);
  }

  /** Makes one passed revision the version that recordings, guides and "all" runs use. */
  async publish(userId: string, projectId: string, workflowId: string, revision: unknown) {
    await this.revisions.assertOwner(userId);
    const row = await this.revisions.getRevision(projectId, workflowId, Number(revision), userId);
    await this.revisions.verifyPin(projectId, row);
    const [run] = await this.db.query(
      `SELECT NOT active AND jsonb_array_length(state->'branches') > 0 AND NOT EXISTS (
         SELECT 1 FROM jsonb_array_elements(state->'branches') b
         WHERE coalesce(b->>'verdict','') <> 'matched'
           AND (b->>'verdict' IS NOT NULL OR b->>'status' IS DISTINCT FROM 'passed')) AS passed
       FROM qa_runs WHERE project_id=$1 AND user_id=$2 AND state->'revision'->>'id'=$3
       ORDER BY created_at DESC, id DESC LIMIT 1`,
      [projectId, userId, row.id],
    );
    if (!run?.passed)
      throw new ConflictException('Run this revision until every branch passes, then publish it');
    await this.db.query('UPDATE workflows SET published_revision=$2 WHERE id=$1', [workflowId, row.revision]);
    return { workflowId, publishedRevision: row.revision };
  }

  async testEnvironments(userId: string, projectId: string) {
    await this.access.assertProjectAccess(userId, projectId);
    return this.db.query(
      `SELECT id AS "environmentRef", kind, origins, deployed_build AS "deployedBuild",
       CASE WHEN kind='test' THEN grants ELSE '[]' END AS grants
       FROM qa_environments WHERE project_id=$1 ORDER BY kind DESC, id`,
      [projectId],
    );
  }

  /** Adds or replaces a test site. A production environment can never be changed or reused here. */
  async saveTestEnvironment(userId: string, projectId: string, input: TestEnvironmentInput) {
    await this.revisions.assertOwner(userId);
    await this.access.assertProjectAccess(userId, projectId);
    const { environmentRef, origin, deployedBuild, grants } = parseTestEnvironment(input);
    return this.db.transaction(async (manager) => {
      await manager.query(`SELECT pg_advisory_xact_lock(hashtextextended('qa-environments',0))`);
      const taken: unknown[] = await manager.query(
        `SELECT id FROM qa_environments WHERE $1=ANY(origins) AND (kind<>'test' OR project_id<>$2)`,
        [origin, projectId],
      );
      if (taken.length)
        throw new ConflictException('This address belongs to another environment, so it cannot be a test site');
      const ids = [...new Set(grants.map((g) => g.workflowId))];
      const linked: unknown[] = await manager.query(
        'SELECT workflow_id FROM workflow_projects WHERE project_id=$1 AND workflow_id=ANY($2::uuid[])',
        [projectId, ids],
      );
      if (linked.length !== ids.length)
        throw new BadRequestException('Link every workflow to this project first');
      const values = [projectId, [origin], deployedBuild, JSON.stringify(grants)];
      const id = environmentRef ?? randomUUID();
      const saved = await manager.query(
        environmentRef
          ? `UPDATE qa_environments SET origins=$2, deployed_build=$3, grants=$4::jsonb
             WHERE id=$5 AND project_id=$1 AND kind='test' RETURNING id`
          : `INSERT INTO qa_environments (id, project_id, kind, origins, deployed_build, grants)
             VALUES ($5,$1,'test',$2,$3,$4::jsonb) RETURNING id`,
        [...values, id],
      );
      if (!(environmentRef ? saved[0] : saved).length)
        throw new NotFoundException('Test environment not found');
      return { environmentRef: id, kind: 'test', origin, deployedBuild, grants: grants.length };
    });
  }
}
