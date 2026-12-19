import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { isUUID } from 'class-validator';
import { DataSource } from 'typeorm';
import { ProjectAccessService } from '../projects/project-access.service';
import { recordingDraft } from './import';
import { WorkflowRevisions } from './revisions';

import type { QaEnvironment } from '../qa-runs/environment.entity';
import { buildGraph } from './screen-graph';
import { WorkflowRevision } from './workflow.entity';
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

const library = (result: string) => `WITH library AS (
 SELECT w.id AS "workflowId", r.id AS "revisionId", r.revision,
 w.published_revision AS "publishedRevision",
 CAST(r.created_at AS TEXT) AS changed, r.draft->>'journey' AS name, r.draft->>'module' AS module
 FROM workflows w JOIN workflow_revisions r
 ON w.project_id=r.project_id AND w.id=r.workflow_id AND w.latest_revision=r.revision
 WHERE w.project_id=$1
 ${result === 'published' ? 'AND w.published_revision=r.revision' : result === 'draft' ? 'AND COALESCE(w.published_revision,0)<>r.revision' : ''}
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
      !['', 'published', 'draft'].includes(result) ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 100
    )
      throw new BadRequestException('Invalid workflow filters');
    const scope = JSON.stringify([projectId, query, module, order, result]);
    const recent = order === 'recent';
    const filtered = library(result);
    const args = [projectId, '%' + query.replace(/[!%_]/g, '!$&') + '%'];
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
      SELECT * FROM library WHERE ($3='' OR module=$3)
      ${cursor != null ? (recent ? 'AND (changed,"workflowId") < ($5,$6)' : 'AND (name,"workflowId") > ($5,$6)') : ''}
      ORDER BY ${recent ? 'changed DESC,"workflowId" DESC' : 'name,"workflowId"'} LIMIT $4`,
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
    if (summaries.length) {
      const runs: {
        revisionId: string;
        id: string;
        active: boolean;
        statuses: string[];
      }[] = await this.db.query(
        `
       SELECT DISTINCT ON (state->'revision'->>'id') state->'revision'->>'id' AS "revisionId",id,active,
       jsonb_path_query_array(state,'$.branches[*].status') AS statuses
       FROM qa_runs WHERE project_id=$1 AND user_id=$2 AND state->'revision'->>'id'=ANY($3::text[])
       ORDER BY state->'revision'->>'id',created_at DESC,id DESC`,
        [projectId, userId, summaries.map((row) => row.revisionId)],
      );
      for (const run of runs) {
        const row = summaries.find((s) => s.revisionId === run.revisionId)!;
        row.lastRunId = run.id;
        row.lastResult = run.active
          ? 'running'
          : run.statuses.includes('failed')
            ? 'failed'
            : run.statuses.length &&
                run.statuses.every((status) => status === 'passed')
              ? 'passed'
              : 'blocked';
      }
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
      SELECT r.id,r.project_id AS "projectId",r.workflow_id AS "workflowId",r.revision,r.draft,env.origins,env.grants
      FROM workflows w JOIN workflow_revisions r ON w.id=r.workflow_id AND w.project_id=r.project_id
      LEFT JOIN qa_environments env ON env.project_id=r.project_id AND env.id::text=r.draft->>'environmentRef'
      WHERE w.project_id=$1 AND ($2::uuid IS NULL OR w.id=$2) AND ($3::uuid IS NULL OR w.id>$3)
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
}
