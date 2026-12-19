import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { buffer } from 'node:stream/consumers';
import { isUUID } from 'class-validator';
import { DataSource, Not, IsNull } from 'typeorm';
import { ProjectAccessService } from '../projects/project-access.service';
import { TasksService } from '../tasks/tasks.service';
import { TaskEvidenceService } from '../tasks/task-evidence.service';
import { Task } from '../tasks/task.entity';
import { TaskStatus } from '../tasks/task.enums';
import { QaRun } from './qa-run.entity';
import { QaFinding } from './finding.entity';
import { Artifacts } from './artifacts';
import type { RunState } from './runner';

export type Routing = {
  decision: 'report' | 'dismiss' | 'defer' | 'auto';
  destinationProjectId?: string;
};
type Attempt = RunState['branches'][number]['attempts'][number];

export function automaticRule(run: QaRun, a: Attempt) {
  const { evaluation: e, diagnosis: d } = a;
  if (
    !process.env.QA_REPORT_RULES ||
    !d?.evidenceRef ||
    e?.status !== 'available' ||
    e.answers?.page.choice !== 'match'
  )
    return;
  const confirmed =
    d.classification === 'product'
      ? a.observation?.errors.some((code) =>
          ['hidden', 'clipped', 'disabled', 'text', 'viewport', 'occluded', 'api-check'].includes(
            code,
          ),
        )
      : d.classification === 'workflow' && a.result === 'changed';
  if (!confirmed) return;
  try {
    const rules = JSON.parse(process.env.QA_REPORT_RULES);
    if (!Array.isArray(rules)) return;
    const rule = rules.find(
      (r) =>
        r?.projectId === run.projectId &&
        r.workflowId === run.state.revision?.workflowId &&
        r.assertion === a.stepId,
    );
    const threshold = rule?.threshold;
    if (
      typeof threshold === 'number' &&
      threshold > 0 &&
      threshold <= 1 &&
      Math.max(...Object.values(e.answers.probabilities)) >= threshold
    )
      return threshold;
  } catch {
    Logger.warn('Invalid QA_REPORT_RULES, automatic filing disabled', 'Reporting');
  }
}

function response(row: QaFinding) {
  return {
    findingId: row.findingId,
    status: ['queued', 'pending'].includes(row.status) ? 'deferred' : row.status,
    reportId: row.reportId ?? undefined,
  };
}

@Injectable()
export class Reporting {
  constructor(
    private db: DataSource,
    private access: ProjectAccessService,
    private tasks: TasksService,
    private evidence: TaskEvidenceService,
    private artifacts: Artifacts,
  ) {}
  private timer?: NodeJS.Timeout;
  onModuleInit() {
    if (!process.env.QA_REPORT_RULES) return;
    const drain = async () => {
      try {
        const rows = await this.db.manager.find(QaFinding, {
          where: { status: 'queued' },
          order: { updatedAt: 'ASC' },
          take: 10,
        });
        for (const {
          audit: { projectId, userId },
          runId,
          findingId,
        } of rows) {
          try {
            await this.routeFinding(projectId, userId, runId, findingId, {
              decision: 'auto',
              destinationProjectId: projectId,
            });
          } catch {
            Logger.warn('Automatic filing needs review: ' + findingId, 'Reporting');
            await this.db.manager.update(
              QaFinding,
              { findingId, status: 'queued' },
              { status: 'deferred' },
            );
          }
        }
      } catch {
        Logger.error('Cannot read queued findings', 'Reporting');
      }
      if (this.timer) this.timer = setTimeout(drain, 5000);
    };
    this.timer = setTimeout(drain, 0);
  }
  onModuleDestroy() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }
  private async owner(projectId: string, userId: string, id: string) {
    const project = await this.access.assertProjectAccess(userId, projectId);
    const run = await this.db.manager.findOneBy(QaRun, { id, projectId, userId });
    if (!run) throw new NotFoundException();
    return { run, org: project.organizationId };
  }
  async list(projectId: string, userId: string, runId: string) {
    await this.owner(projectId, userId, runId);
    return (await this.db.manager.find(QaFinding, { where: { runId } })).map(response);
  }
  async routeFinding(
    projectId: string,
    userId: string,
    runId: string,
    findingId: string,
    input: Routing,
  ) {
    if (!['report', 'dismiss', 'defer', 'auto'].includes(input?.decision))
      throw new BadRequestException();
    const { decision, destinationProjectId } = input;
    if (destinationProjectId && destinationProjectId !== projectId) throw new ForbiddenException();
    const { run, org } = await this.owner(projectId, userId, runId);
    const { revision, branches, environment, options } = run.state;
    const branch = branches.find((b) =>
      b.attempts.some((a) => a.diagnosis?.findingId === findingId),
    );
    const a = branch?.attempts.find((item) => item.diagnosis?.findingId === findingId);
    const d = a?.diagnosis;
    if (!branch || !a || !d) throw new NotFoundException();
    const step = revision?.draft.steps.find((s) => s.id === a.stepId);
    const path = branch.attempts
      .slice(0, branch.attempts.indexOf(a) + 1)
      .map((t) => t.stepId)
      .filter((s, i, p) => i === 0 || s !== p[i - 1]);
    // Branch UUIDs are per run. Use the pinned path and persona across runs.
    const key = createHash('sha256')
      .update(
        JSON.stringify([
          projectId,
          revision?.workflowId,
          branch.persona,
          path,
          a.stepId,
          d.classification,
          d.reason.trim().toLowerCase().replace(/\s+/g, ' '),
        ]),
      )
      .digest('hex');
    const threshold = decision === 'auto' ? automaticRule(run, a) : undefined;
    return this.db.transaction(async (tx) => {
      // Avoid exhausting the pool with duplicate requests while task services use their own connections.
      const [claim] = await tx.query(
        'SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS acquired',
        [key],
      );
      if (!claim.acquired) return { findingId, status: 'deferred' };
      const old = await tx.findOneBy(QaFinding, { findingId });
      if (
        old &&
        (['created', 'linked', 'dismissed'].includes(old.status) ||
          (decision === 'auto' && old.status === 'deferred'))
      )
        return response(old);
      const row = Object.assign(new QaFinding(), {
        findingId,
        runId,
        key,
        reportId: old?.reportId ?? null,
        audit: old?.reportId
          ? old.audit
          : {
              projectId,
              userId,
              decision,
              threshold,
              branchId: branch.id,
              sourceBinding: options.sourceBinding,
              classification: d.classification,
              reason: d.reason,
            },
      });
      const save = async (status: QaFinding['status']) => {
        row.status = status;
        await tx.save(row);
        return response(row);
      };
      if (decision === 'dismiss' || decision === 'defer') {
        if (old?.reportId) return response(old);
        return save(decision === 'dismiss' ? 'dismissed' : 'deferred');
      }
      if (
        !destinationProjectId ||
        !revision ||
        !step ||
        branch.status !== 'failed' ||
        !['product', 'workflow', 'improvement'].includes(d.classification) ||
        !isUUID(d.evidenceRef) ||
        (decision === 'auto' && !threshold)
      )
        return save('deferred');
      let bytes: Buffer;
      try {
        bytes = await buffer((await this.artifacts.get(runId, d.evidenceRef!)).getStream());
      } catch {
        Logger.warn('Original finding evidence unavailable: ' + findingId, 'Reporting');
        return save('deferred');
      }
      if (!bytes.length) return save('deferred');
      const scope = [userId, org, projectId] as const;
      let created = false;
      if (!row.reportId) {
        const matches = await tx.find(QaFinding, {
          where: { key, reportId: Not(IsNull()) },
          order: { updatedAt: 'DESC' },
        });
        for (const match of matches) {
          const task = await tx.findOneBy(Task, { id: match.reportId!, projectId });
          if (
            task &&
            task.status !== TaskStatus.DONE &&
            (d.classification === 'improvement' || task.isBug || match.status === 'pending')
          ) {
            row.reportId = task.id;
            break;
          }
        }
      }
      const summary = [
        `Replay ${revision.draft.journey} as ${branch.persona} through ${path.join(' → ')}.`,
        `Revision ${revision.revision}, build ${environment.deployedBuild ?? 'unknown'}, run ${runId}.`,
        `Expected: ${step.outcome.expected.join(', ') || a.action}. Forbidden: ${step.outcome.forbidden.join(', ') || 'none'}.`,
        `Actual: ${a.result} (${d.reason}). Errors: ${a.observation?.errors.filter((e) => ['hidden', 'clipped', 'disabled', 'text', 'viewport', 'occluded', 'api-check', 'unstable', 'action', 'missing'].includes(e)).join(', ') || 'none'}.`,
      ].join('\n');
      if (!row.reportId) {
        const kind =
          d.classification === 'workflow'
            ? 'Fix workflow'
            : d.classification === 'product'
              ? 'Product defect'
              : 'Improvement';
        await this.tasks.create(
          ...scope,
          {
            title: `${kind}: ${step.id} (${d.reason})`.slice(0, 250),
            planCodeDescription: summary,
          },
          async (manager, id) => {
            row.reportId = id;
            row.status = 'pending';
            await manager.save(row);
          },
        );
        created = true;
      }
      const id = row.reportId!;
      const target = await tx.findOneBy(Task, { id, projectId });
      if (!target || target.status === TaskStatus.DONE) return save('deferred');
      if (
        d.classification !== 'improvement' &&
        !target.isBug &&
        (created || old?.status === 'pending')
      )
        await this.tasks.update(...scope, id, { isBug: true, bugReason: summary });
      const originalname = 'qa-' + findingId + '.png';
      if (
        !(await this.evidence.list(...scope, id)).some((f) => f.originalFilename === originalname)
      ) {
        await this.evidence.upload(...scope, id, {
          originalname,
          mimetype: 'image/png',
          size: bytes.length,
          buffer: bytes,
        });
      }
      return save(created ? 'created' : 'linked');
    });
  }
}
