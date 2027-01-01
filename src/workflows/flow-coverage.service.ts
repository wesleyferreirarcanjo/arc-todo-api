import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { ProjectAccessService } from '../projects/project-access.service';
import {
  buildCoverage,
  flowsOf,
  type CoverageRecord,
  type CoverageWorkflow,
  type FlowRef,
} from './flow-coverage';
import { WorkflowRevisions } from './revisions';
import { library } from './workflows.service';

const MAX_FLOWS = 500;
const MAX_REASON = 300;
/** PostgreSQL text cannot hold a NUL character. */
const isText = (value: unknown): value is string =>
  typeof value === 'string' && !value.includes('\0');
type InMap<T> = T & { mapId: string };

function flowRef(value: unknown): FlowRef {
  const flow = value as Partial<FlowRef> | null;
  if (
    !flow ||
    typeof flow !== 'object' ||
    !isText(flow.featureId) ||
    !flow.featureId ||
    (flow.caseId !== undefined && !isText(flow.caseId))
  )
    throw new BadRequestException('Each flow needs a featureId and, for a case, its caseId');
  return { featureId: flow.featureId, caseId: flow.caseId ?? '' };
}

@Injectable()
export class FlowCoverageService {
  constructor(
    private readonly db: DataSource,
    private readonly access: ProjectAccessService,
    private readonly revisions: WorkflowRevisions,
  ) {}

  /** Without mapId: the totals of each app. With it: every module, feature and flow of that app. */
  async read(userId: string, projectId: string, mapId?: unknown) {
    if (mapId !== undefined && !isText(mapId))
      throw new BadRequestException('Invalid map');
    await this.access.assertProjectAccess(userId, projectId);
    const maps: { mapId: string; name: string }[] = await this.db.query(
      `SELECT map_id AS "mapId", name FROM project_products
       WHERE project_id=$1 AND ($2::text IS NULL OR map_id=$2) ORDER BY name, map_id`,
      [projectId, mapId ?? null],
    );
    if (mapId !== undefined && !maps.length) throw new NotFoundException('Product map not found');

    const [records, links, skips, workflows] = await Promise.all([
      this.records(this.db.manager, projectId, mapId),
      // Links of every map, so a workflow that covers another app is not reported as forgotten.
      this.db.query(
        `SELECT map_id AS "mapId", feature_id AS "featureId", case_id AS "caseId", workflow_id AS "workflowId"
         FROM workflow_flows WHERE project_id=$1 ORDER BY map_id, feature_id, case_id, workflow_id`,
        [projectId],
      ) as Promise<InMap<FlowRef & { workflowId: string }>[]>,
      this.db.query(
        `SELECT map_id AS "mapId", feature_id AS "featureId", case_id AS "caseId", reason
         FROM workflow_flow_skips WHERE project_id=$1`,
        [projectId],
      ) as Promise<InMap<FlowRef & { reason: string }>[]>,
      this.db.query(
        library('') +
          ` SELECT "workflowId", revision, name, "lastResult", "lastRunId" FROM library ORDER BY name, "workflowId"`,
        [projectId, '%%', userId],
      ) as Promise<CoverageWorkflow[]>,
    ]);
    const coverage = (map: string) => {
      const here = (row: { mapId: string }) => row.mapId === map;
      return buildCoverage(records.filter(here), links.filter(here), skips.filter(here), workflows);
    };
    if (mapId === undefined)
      return {
        apps: maps.map((map) => {
          const { total, covered, skipped, percent } = coverage(map.mapId);
          return { ...map, total, covered, skipped, percent };
        }),
      };
    const result = coverage(mapId);
    const elsewhere = new Set(links.filter((l) => l.mapId !== mapId).map((l) => l.workflowId));
    return {
      ...maps[0],
      ...result,
      unlinked: result.unlinked.filter((w) => !elsewhere.has(w.workflowId)),
    };
  }

  /** Replaces the flows of one app that a workflow covers. Creates no workflow revision. */
  async saveFlows(userId: string, projectId: string, workflowId: string, mapId: unknown, flows: unknown) {
    if (!Array.isArray(flows) || flows.length > MAX_FLOWS)
      throw new BadRequestException(`flows must be a list of at most ${MAX_FLOWS}`);
    const refs = flows.map(flowRef);
    await this.authorize(userId, projectId);
    await this.db.transaction(async (manager) => {
      // The lock also makes two saves of the same workflow wait for each other.
      const linked: unknown[] = await manager.query(
        'SELECT 1 FROM workflow_projects WHERE project_id=$1 AND workflow_id=$2 FOR UPDATE',
        [projectId, workflowId],
      );
      if (!linked.length) throw new NotFoundException('Workflow not found');
      await this.assertFlows(manager, projectId, mapId, refs);
      await manager.query(
        'DELETE FROM workflow_flows WHERE project_id=$1 AND map_id=$2 AND workflow_id=$3',
        [projectId, mapId, workflowId],
      );
      await manager.query(
        `INSERT INTO workflow_flows (project_id, map_id, workflow_id, feature_id, case_id)
         SELECT $1, $2, $3, * FROM unnest($4::text[], $5::text[]) ON CONFLICT DO NOTHING`,
        [projectId, mapId, workflowId, refs.map((f) => f.featureId), refs.map((f) => f.caseId)],
      );
    });
    return { workflowId, mapId, flows: refs };
  }

  /** Marks a flow as impossible to test on a screen; a null reason removes the mark. */
  async saveSkip(userId: string, projectId: string, mapId: unknown, flow: unknown, reason: unknown) {
    const ref = flowRef(flow);
    const text = typeof reason === 'string' ? reason.trim() : reason;
    if (text !== null && (!isText(text) || !text || text.length > MAX_REASON))
      throw new BadRequestException(`reason must be 1 to ${MAX_REASON} characters, or null to remove it`);
    await this.authorize(userId, projectId);
    await this.db.transaction(async (manager) => {
      const key = [projectId, mapId, ref.featureId, ref.caseId];
      if (text === null && isText(mapId)) {
        // A mark can outlive its flow, so an existing one is removed without asking the map.
        const [removed]: [unknown[]] = await manager.query(
          `DELETE FROM workflow_flow_skips
           WHERE project_id=$1 AND map_id=$2 AND feature_id=$3 AND case_id=$4 RETURNING 1`,
          key,
        );
        if (removed.length) return;
      }
      await this.assertFlows(manager, projectId, mapId, [ref]);
      if (text !== null)
        await manager.query(
          `INSERT INTO workflow_flow_skips (project_id, map_id, feature_id, case_id, reason)
           VALUES ($1,$2,$3,$4,$5)
           ON CONFLICT (project_id, map_id, feature_id, case_id) DO UPDATE SET reason=excluded.reason`,
          [...key, text],
        );
    });
    return { mapId, ...ref, reason: text };
  }

  private async authorize(userId: string, projectId: string) {
    await this.revisions.assertOwner(userId);
    await this.access.assertProjectAccess(userId, projectId);
  }

  private records(manager: EntityManager, projectId: string, mapId?: string): Promise<InMap<CoverageRecord>[]> {
    return manager.query(
      `SELECT map_id AS "mapId", id, kind, parent_id AS "parentId", title,
       CASE WHEN kind='feature' THEN jsonb_build_object('cases', body->'cases') END AS body
       FROM project_product_records WHERE project_id=$1 AND ($2::text IS NULL OR map_id=$2)
       ORDER BY lower(title), id`,
      [projectId, mapId ?? null],
    );
  }

  private async assertFlows(manager: EntityManager, projectId: string, mapId: unknown, refs: FlowRef[]) {
    if (!isText(mapId) || !mapId) throw new BadRequestException('mapId is required');
    const maps: unknown[] = await manager.query(
      'SELECT 1 FROM project_products WHERE project_id=$1 AND map_id=$2 FOR KEY SHARE',
      [projectId, mapId],
    );
    if (!maps.length) throw new NotFoundException('Product map not found');
    const features = new Map(
      (await this.records(manager, projectId, mapId))
        .filter((r) => r.kind === 'feature')
        .map((r) => [r.id, new Set(flowsOf(r).map((f) => f.caseId))]),
    );
    const unknown = refs.find((ref) => !features.get(ref.featureId)?.has(ref.caseId));
    if (unknown)
      throw new BadRequestException(`Unknown flow: ${[unknown.featureId, unknown.caseId].filter(Boolean).join('/')}`);
  }
}
