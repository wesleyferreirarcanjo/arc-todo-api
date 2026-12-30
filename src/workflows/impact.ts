import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { isUUID } from 'class-validator';
import { isDeepStrictEqual } from 'node:util';
import { DataSource } from 'typeorm';
import { ProjectAccessService } from '../projects/project-access.service';
import { Impact, ImpactReview, Delivery } from './impact.entity';
import { WorkflowRevision } from './workflow.entity';
import type { VerificationPlan } from '../tasks/verification-plan';

export function shadowChecks(plan: VerificationPlan, widerApproved = false) {
  return plan.outcomes.map(({ id, checks }) => ({
    outcomeId: id,
    checks: [...new Map(checks.filter(c => c.state !== 'inapplicable').map(c => [c.fingerprint, c])).values()]
      .map(check => ({ check, selected: check.state === 'reuse' && (check.affected || widerApproved === true) })),
  }));
}

const key = (v: unknown) =>
  typeof v === 'string' && /^[a-zA-Z0-9_.:/-]{1,200}$/.test(v);
const safe = (v: string, limit: number) =>
  typeof v === 'string' &&
  v.trim() &&
  v.length <= limit &&
  !/[\x00-\x1f]|(?:password|secret|token|authorization|api[_-]?key)\s*[:=]|bearer\s+|:\/\/[^/]*@/i.test(
    v,
  );
const fingerprint = (v: string) =>
  /^[a-f\d]{32,128}$/i.test(v.trim()) ? v.trim().toLowerCase() : v.trim();

export function normalize(input: Delivery): Delivery {
  if (
    !input ||
    ![
      input.repository,
      input.requestId,
      input.environmentRef,
      input.sourceRevision,
    ].every(key) ||
    !['development', 'deployment', 'rollback'].includes(input.stage) ||
    ((input.stage !== 'development' || input.buildRef !== undefined) &&
      !key(input.buildRef)) ||
    !Array.isArray(input.changedRefs) ||
    !input.changedRefs.length ||
    input.changedRefs.length > 500
  )
    throw new BadRequestException('Invalid delivery');
  const {
    repository,
    requestId,
    environmentRef,
    sourceRevision,
    stage,
    buildRef,
  } = input;
  const refs = new Map<string, string | null>();
  for (const item of input.changedRefs) {
    if (
      !item ||
      !safe(item.ref, 512) ||
      (item.fingerprint !== null && !safe(item.fingerprint, 256))
    )
      throw new BadRequestException('Invalid change');
    const ref = item.ref.trim();
    const value =
      item.fingerprint === null ? null : fingerprint(item.fingerprint);
    if (refs.has(ref) && refs.get(ref) !== value)
      throw new BadRequestException('Conflicting fingerprints');
    refs.set(ref, value);
  }
  const changedRefs = [...refs]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([ref, fingerprint]) => ({ ref, fingerprint }));
  return {
    repository,
    requestId,
    environmentRef,
    sourceRevision,
    stage,
    ...(buildRef ? { buildRef } : {}),
    changedRefs,
  };
}

function differences(row: WorkflowRevision, delivery: Delivery) {
  const refs = new Map(delivery.changedRefs.map((v) => [v.ref, v.fingerprint]));
  return row.draft.steps.flatMap((step) =>
    (step.dependencies ?? []).flatMap((dep) => {
      const after = refs.get(dep.ref);
      const before = fingerprint(dep.fingerprint);
      if (
        dep.repository !== delivery.repository ||
        after === undefined ||
        before === after
      )
        return [];
      return [{ step, ref: dep.ref, before, after }];
    }),
  );
}

export function affected(rows: WorkflowRevision[], delivery: Delivery) {
  return rows.flatMap((row) => {
    const stepIds = [
      ...new Set(differences(row, delivery).map((d) => d.step.id)),
    ];
    return stepIds.length
      ? [{ workflowId: row.workflowId, revision: row.revision, stepIds }]
      : [];
  });
}

export function snapshot(previous: Impact | undefined, delivery: Delivery) {
  if (delivery.stage === 'rollback' && previous) return previous.snapshot;
  const refs = new Map(previous?.snapshot.map((v) => [v.ref, v.fingerprint]));
  for (const v of delivery.changedRefs) refs.set(v.ref, v.fingerprint);
  return [...refs].map(([ref, fingerprint]) => ({ ref, fingerprint }));
}

const result = (event: Impact) => ({
  impactId: event.id,
  stage: event.delivery.stage,
  affected: event.affected,
});

@Injectable()
export class WorkflowImpact {
  constructor(
    private db: DataSource,
    private access: ProjectAccessService,
  ) {}

  async recordImpact(projectId: string, userId: string, input: Delivery) {
    await this.access.assertProjectAccess(userId, projectId);
    const delivery = normalize(input);
    const { repository, environmentRef, requestId, stage, buildRef } = delivery;
    return this.db.transaction(async (tx) => {
      await tx.query('SELECT id FROM projects WHERE id=$1 FOR UPDATE', [
        projectId,
      ]);
      const existing = await tx.findOneBy(Impact, { projectId, requestId });
      if (existing) {
        if (!isDeepStrictEqual(existing.delivery, delivery))
          throw new ConflictException('Request ID already used');
        return result(existing);
      }
      if (stage !== 'development') {
        const [current] = await tx.query(
          'SELECT deployed_build FROM qa_environments WHERE project_id=$1 AND id::text=$2 FOR SHARE',
          [projectId, environmentRef],
        );
        if (!current || current.deployed_build !== buildRef)
          throw new ConflictException(
            'The build does not match the deployed environment',
          );
      }
      const previous = await tx
        .createQueryBuilder(Impact, 'i')
        .where({ projectId, environmentRef, repository })
        .andWhere(
          stage === 'development'
            ? "i.delivery->>'stage'='development'"
            : stage === 'rollback'
              ? "i.delivery->>'stage'<>'development' AND i.delivery->>'buildRef'=:buildRef"
              : "i.delivery->>'stage'<>'development'",
          { buildRef },
        )
        .orderBy('i.seq', 'DESC')
        .getOne();
      const state = snapshot(previous ?? undefined, delivery);
      const delta =
        stage === 'rollback'
          ? state
          : delivery.changedRefs.filter(
              (item) =>
                !previous?.snapshot.some(
                  (v) =>
                    v.ref === item.ref && v.fingerprint === item.fingerprint,
                ),
            );
      const rows: WorkflowRevision[] = delta.length
        ? await tx.query(
            `
        SELECT r.workflow_id AS "workflowId",r.revision,r.draft
        FROM workflow_revisions r JOIN workflows w ON w.id=r.workflow_id
        JOIN workflow_projects p ON p.workflow_id=w.id AND p.project_id=$1
        WHERE r.draft->>'environmentRef'=$2
        AND r.revision IN (w.latest_revision,w.published_revision)
        AND (r.draft->'steps') @> ANY($3::jsonb[])
        ORDER BY r.workflow_id,r.revision`,
            [
              projectId,
              environmentRef,
              delta.map(({ ref }) =>
                JSON.stringify([{ dependencies: [{ repository, ref }] }]),
              ),
            ],
          )
        : [];
      return result(
        await tx.save(Impact, {
          projectId,
          requestId,
          repository,
          environmentRef,
          delivery,
          snapshot: state,
          restoredFrom:
            stage === 'rollback' && previous
              ? (previous.restoredFrom ?? previous.seq)
              : null,
          affected: affected(rows, { ...delivery, changedRefs: delta }),
        }),
      );
    });
  }

  async recommend(projectId: string, userId: string, id: string) {
    await this.access.assertProjectAccess(userId, projectId);
    const event = await this.db.manager.findOneBy(Impact, { projectId, id });
    if (!event) throw new NotFoundException();
    const count = event.affected.reduce((n, r) => n + r.stepIds.length, 0);
    return {
      impactId: id,
      draft: count
        ? `Review ${count} affected ${count === 1 ? 'step' : 'steps'} against ${event.delivery.buildRef ?? event.delivery.sourceRevision} and verify the expected outcomes.`
        : null,
    };
  }

  async listImpact(
    row: WorkflowRevision,
    userId: string,
    environmentRef: string,
    buildRef?: string,
  ) {
    if (
      !key(environmentRef) ||
      row.draft.environmentRef !== environmentRef ||
      (buildRef !== undefined && !key(buildRef))
    )
      throw new BadRequestException('Invalid impact scope');
    const { projectId, workflowId, revision } = row;
    const events = await this.db
      .createQueryBuilder(Impact, 'i')
      .distinctOn(['i.repository', "(i.delivery->>'stage'='development')"])
      .where({ projectId, environmentRef })
      .andWhere(
        buildRef
          ? "i.delivery->>'buildRef'=:buildRef AND i.delivery->>'stage'<>'development'"
          : 'TRUE',
        { buildRef },
      )
      .orderBy('i.repository')
      .addOrderBy("(i.delivery->>'stage'='development')")
      .addOrderBy('i.seq', 'DESC')
      .getMany();
    const releases = events
      .filter((e) => e.delivery.stage !== 'development')
      .sort((a, b) => b.seq - a.seq);
    const deployedBuild = releases[0]?.delivery.buildRef ?? null;
    const reviews = await this.db.manager.findBy(ImpactReview, {
      revisionId: row.id,
      environmentRef,
    });
    const changes = events.flatMap((event) => {
      const { stage, sourceRevision, buildRef } = event.delivery;
      const release = releases.find((r) => r.repository === event.repository);
      if (
        stage !== 'development' &&
        reviews.some(
          (r) =>
            r.buildRef === buildRef &&
            r.through >= (event.restoredFrom ?? event.seq),
        )
      )
        return [];
      const changes: {
        impactId: string;
        stage: Delivery['stage'];
        sourceRevision: string;
        buildRef: string | null;
        ref: string;
        before: string;
        after: string | null;
        reason: string;
        steps: { id: string; screenId: string; expected: string[] }[];
      }[] = [];
      for (const { step, ref, before, after } of differences(row, {
        ...event.delivery,
        changedRefs: event.snapshot,
      })) {
        if (
          stage === 'development' &&
          release &&
          release.snapshot.some((v) => v.ref === ref && v.fingerprint === after)
        )
          continue;
        const info = {
          id: step.id,
          screenId: step.screenId,
          expected: step.outcome.expected,
        };
        const prior = changes.find((c) => c.ref === ref && c.before === before);
        if (prior) prior.steps.push(info);
        else
          changes.push({
            impactId: event.id,
            stage,
            sourceRevision,
            buildRef: buildRef ?? null,
            ref,
            before,
            after,
            reason: after === null ? 'missing' : 'changed',
            steps: [info],
          });
      }
      return changes;
    });
    const seen: { screen: string }[] = await this.db.query(
      `
      SELECT DISTINCT e.data->>'screenId' AS screen FROM qa_runs q JOIN qa_run_events e ON q.id=e.run_id
      WHERE q.project_id=$1 AND q.user_id=$2 AND q.state->'revision'->>'id'=$3
      AND q.state->'environment'->>'id'=$4 AND q.state->'environment'->>'deployedBuild'=$5
      AND e.data->>'outcome' IN ('passed','equivalent') AND coalesce(e.data->>'before',e.data->>'after') IS NOT NULL`,
      [projectId, userId, row.id, environmentRef, deployedBuild],
    );
    return {
      workflowId,
      revision,
      environmentRef,
      deployedBuild,
      changes,
      uncoveredScreens: row.draft.screens
        .map((s) => s.id)
        .filter((id) => !seen.some((r) => r.screen === id)),
    };
  }

  async review(
    row: WorkflowRevision,
    userId: string,
    environmentRef: string,
    buildRef: string,
    runId: string,
  ) {
    if (!isUUID(runId) || !key(buildRef)) throw new BadRequestException();
    const { changes } = await this.listImpact(
      row,
      userId,
      environmentRef,
      buildRef,
    );
    if (!changes.length) throw new ConflictException('No changes to review');
    const [verified] = await this.db.query(
      `
      SELECT max(i.seq) AS through FROM workflow_impacts i JOIN qa_runs q ON q.project_id=i.project_id
      WHERE i.project_id=$1 AND q.user_id=$2 AND q.state->'revision'->>'id'=$3 AND q.state->'environment'->>'id'=$4
      AND q.state->'environment'->>'deployedBuild'=$5 AND q.id=$6 AND NOT q.active
      AND jsonb_array_length(q.state->'branches')>0
      AND NOT EXISTS(SELECT FROM jsonb_array_elements(q.state->'branches') b WHERE b->>'status' IS DISTINCT FROM 'passed')
      AND i.id=ANY($7::uuid[]) AND q.created_at>i.created_at
      AND NOT EXISTS(SELECT FROM unnest($8::text[]) s WHERE NOT EXISTS(
        SELECT FROM qa_run_events e WHERE e.run_id=q.id AND e.data->>'stepId'=s AND e.data->>'outcome' IN ('passed','equivalent') AND coalesce(e.data->>'before',e.data->>'after') IS NOT NULL))
      HAVING count(*)=cardinality($7::uuid[])`,
      [
        row.projectId,
        userId,
        row.id,
        environmentRef,
        buildRef,
        runId,
        [...new Set(changes.map((c) => c.impactId))],
        changes.flatMap((c) => c.steps.map((s) => s.id)),
      ],
    );
    if (!verified)
      throw new ConflictException('Verify the affected steps before review');
    await this.db.manager.upsert(
      ImpactReview,
      {
        revisionId: row.id,
        environmentRef,
        buildRef,
        runId,
        through: verified.through,
      },
      ['revisionId', 'environmentRef', 'buildRef'],
    );
    return { reviewed: true };
  }
}
