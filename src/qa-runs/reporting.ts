import type { ContractCheck } from '../qa-worker/resource-scenario';
import { isDeepStrictEqual } from 'node:util';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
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
import { recordedShadow, ShadowScope } from './shadow';

export type Routing = {
  decision: 'report' | 'dismiss' | 'defer' | 'auto';
  destinationProjectId?: string;
};
type Attempt = RunState['branches'][number]['attempts'][number];

function blocked(run: QaRun, a: Attempt) {
  if (run.state.revision?.draft.expectedFailure || a.verdict) return 'expected-control';
  const { diagnosis: d, comparison: c, observation, evaluation } = a;
  if (
    a.result !== 'failed' ||
    a.action !== 'assert' ||
    d?.classification !== 'product' ||
    !isUUID(d.evidenceRef) ||
    !c?.ready ||
    !['text', 'api-check'].includes(c.errorCode) ||
    d.reason !== c.errorCode ||
    observation?.errors.length !== 1 ||
    observation.errors[0] !== c.errorCode ||
    evaluation?.status !== 'available' ||
    evaluation.answers?.page.choice !== 'match'
  ) return 'insufficient-evidence';
}

export function automaticRule(run: QaRun, a: Attempt) {
  if (!process.env.QA_REPORT_RULES || blocked(run, a)) return;
  const score = a.evaluation?.answers?.probabilities.result;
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
      typeof score === 'number' && score >= threshold && score <= 1
    )
      return threshold;
  } catch {
    Logger.warn('Invalid QA_REPORT_RULES, automatic filing disabled', 'Reporting');
  }
}

export function automaticDecision(run: QaRun, branch: RunState['branches'][number], a: Attempt) {
  if (branch.request || branch.status !== 'failed' || branch.attempts.at(-1) !== a)
    return { routingReason: 'human-review', threshold: undefined };
  const threshold = automaticRule(run, a);
  return { threshold, routingReason: threshold ? 'queued' : blocked(run, a) ?? 'unapproved-rule' };
}

function response(row: QaFinding) {
  return {
    findingId: row.findingId,
    runId: row.runId,
    reason: row.audit.routingReason,
    comparison: row.audit.comparison,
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
              { status: 'deferred', audit: () => `audit || '{"routingReason":"delivery-failed"}'::jsonb` },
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
      (b.reviewReceipt?.disposition === 'rejected' && b.reviewReceipt.followUp === findingId) ||
      b.attempts.some((a) => a.diagnosis?.findingId === findingId),
    );
    const human = branch?.reviewReceipt?.followUp === findingId ? branch.reviewReceipt : undefined;
    // Project an explicit report into the existing evidence path without rewriting machine history.
    const a: Attempt | undefined = human ? {
      seq: human.attempt.seq, stepId: human.stepId, action: 'manual', at: human.at, worker: human.userId,
      result: 'rejected', diagnosis: { findingId, classification: 'product', reason: human.response.note!,
        evidenceRef: human.response.evidence?.after ?? human.response.evidence?.before },
    } : branch?.attempts.find((item) => item.diagnosis?.findingId === findingId);
    const d = a?.diagnosis;
    if (!branch || !a || !d) throw new NotFoundException();
    const step = revision?.draft.steps.find((s) => s.id === a.stepId);
    const path = branch.attempts
      .slice(0, human ? branch.attempts.length : branch.attempts.indexOf(a) + 1)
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
    const { threshold, routingReason } = automaticDecision(run, branch, a);
    const deliver = () => this.db.transaction(async (tx) => {
      // Avoid exhausting the pool with duplicate requests while task services use their own connections.
      const [claim] = await tx.query(
        'SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS acquired',
        [key],
      );
      if (!claim.acquired) return;
      const old = await tx.findOneBy(QaFinding, { findingId });
      if (
        old &&
        (['created', 'linked', 'dismissed'].includes(old.status) ||
          (decision === 'auto' &&
            (old.status === 'deferred' || old.audit.decision !== 'auto')))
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
              threshold: decision === 'auto' ? threshold : undefined,
              comparison: a.comparison,
              branchId: branch.id,
              sourceBinding: options?.sourceBinding,
              classification: d.classification,
              reason: d.reason,
            },
      });
      const save = async (status: QaFinding['status'], reason: string) => {
        row.audit.routingReason = reason;
        row.status = status;
        await tx.save(row);
        return response(row);
      };
      if (decision === 'dismiss' || decision === 'defer') {
        if (old?.reportId) return response(old);
        const status = decision === 'dismiss' ? 'dismissed' : 'deferred';
        return save(status, status);
      }
      if (decision === 'auto' && !threshold) return save('deferred', routingReason);
      if (branch.request) return save('deferred', 'human-review');
      if (
        !destinationProjectId ||
        !revision ||
        !step ||
        (human ? decision !== 'report' || human.blockers.includes('missing-evidence') : branch.status !== 'failed') ||
        !['product', 'workflow', 'improvement'].includes(d.classification) ||
        !isUUID(d.evidenceRef)
      )
        return save('deferred', 'insufficient-evidence');
      let bytes: Buffer;
      try {
        bytes = await buffer((await this.artifacts.get(runId, d.evidenceRef!)).getStream());
      } catch {
        Logger.warn('Original finding evidence unavailable: ' + findingId, 'Reporting');
        return save('deferred', 'evidence-unavailable');
      }
      if (!bytes.length) return save('deferred', 'evidence-unavailable');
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
            row.audit.routingReason = 'queued';
            await manager.save(row);
          },
        );
        created = true;
      }
      const id = row.reportId!;
      const target = await tx.findOneBy(Task, { id, projectId });
      if (!target || target.status === TaskStatus.DONE) return save('deferred', 'human-review');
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
      return save(created ? 'created' : 'linked', 'reported');
    });
    // Release the connection between attempts so the winning request can finish.
    for (let retry = 0; retry < 7; retry++) {
      const result = await deliver();
      if (result) return result;
      if (retry < 6) await delay(25 * 2 ** retry);
    }
    return { findingId, runId, status: 'deferred', reason: 'queued' };
  }
}

export function resourceReport(checks: ContractCheck[], applicationPassed: boolean) {
  const drift = checks.filter(c => c.revision !== c.expected.revision || !isDeepStrictEqual(c.expected, c.actual)).map(c => c.name);
  const reason = drift.length ? 'contract-mismatch'
    : !checks.length || checks.some(c => !c.exercised) ? 'missing-evidence'
    : applicationPassed === true ? 'passed' : 'application-failure';
  return { reason, drift, certifiable: reason === 'passed' };
}

export type VolumeSample = {
  latencyMs: number;
  error: boolean;
  correct: boolean;
  memory: number;
  storage: number;
};
export type VolumeBudgets = {
  p95Ms: number;
  p99Ms: number;
  errorRate: number;
  memoryGrowth: number;
  recoveryMs: number;
  minRps: number;
};

export function volumeReport(samples: VolumeSample[], durationMs: number, recoveryMs: number | undefined,
  budgets: VolumeBudgets) {
  const valid = (n?: number) => typeof n === 'number' && Number.isFinite(n) && n >= 0;
  const count = samples.length;
  const times = samples.map(s => s.latencyMs).sort((a, b) => a - b);
  const percentile = (p: number) => times[Math.ceil(count * p) - 1];
  const errors = samples.filter(s => s.error).length;
  const peak = (key: 'memory' | 'storage') => samples.reduce((max, s) => Math.max(max, s[key]), 0);
  const metrics = {
    p95Ms: percentile(.95), p99Ms: percentile(.99), errorRate: errors / count,
    memoryGrowth: count ? Math.max(0, samples[count - 1].memory - samples[0].memory) : undefined,
    recoveryMs, minRps: count * 1000 / durationMs,
  };
  const checks = (Object.keys(metrics) as (keyof VolumeBudgets)[]).map(key => {
    const limit = budgets?.[key];
    const value = metrics[key];
    const known = valid(limit) && valid(value) && (key !== 'errorRate' || limit <= 1);
    return { key, limit, value, verdict: !known ? 'inconclusive'
      : (key === 'minRps' ? value! >= limit : value! <= limit) ? 'passed' : 'failed' };
  });
  const complete = Object.keys(budgets ?? {}).every(key => Object.keys(metrics).includes(key)) &&
    count > 0 && valid(durationMs) && durationMs > 0 &&
    samples.every(s => valid(s.latencyMs) && valid(s.memory) && valid(s.storage) &&
      typeof s.error === 'boolean' && typeof s.correct === 'boolean');
  const correct = samples.every(s => s.correct === true);
  const verdict = !complete ? 'inconclusive' : !correct || checks.some(c => c.verdict === 'failed')
    ? 'failed' : checks.every(c => c.verdict === 'passed') ? 'passed' : 'inconclusive';
  return { count, durationMs, errors, correct: complete && correct, memoryPeak: peak('memory'),
    storagePeak: peak('storage'), checks, verdict };
}

type ManualResult = ShadowScope & {
  outcomeId: string; verdict: 'pass' | 'fail'; steps: number; elapsedMs: number;
};

export function compareShadow(handle: Parameters<typeof recordedShadow>[0], manual: ManualResult[]) {
  const run = recordedShadow(handle);
  let agreement = 0, missedDefects = 0, falseAlarms = 0, avoidedSteps = 0, timeSavedMs = 0;
  const results = run.results.map(result => {
    const observations = manual.filter(m => m.outcomeId === result.outcomeId && m.planRevision === run.planRevision &&
      m.environment === run.environment && m.build === run.build && m.dataVersion === run.dataVersion);
    const first = observations[0];
    const independent = first && observations.every(m => m.verdict === first.verdict && m.steps === first.steps &&
      m.elapsedMs === first.elapsedMs) && ['pass', 'fail'].includes(first.verdict) &&
      [first.steps, first.elapsedMs].every(n => Number.isSafeInteger(n) && n >= 0);
    const human = independent ? first.verdict : 'unresolved';
    let difference = 'unresolved';
    if (human !== 'unresolved' && result.verdict !== 'unresolved') {
      if (human === result.verdict) {
        agreement++;
        difference = 'agree';
        if (human === 'pass') {
          avoidedSteps += first.steps;
          timeSavedMs += Math.max(0, first.elapsedMs - result.checks.reduce((sum, c) => sum + c.elapsedMs, 0));
        }
      } else if (human === 'fail') {
        missedDefects++;
        difference = 'missed-defect';
      } else {
        falseAlarms++;
        difference = 'false-alarm';
      }
    }
    return { ...result, human, difference };
  });
  const untestedBranches = results.flatMap(r => r.checks.filter(c =>
    !['passed', 'product', 'negative-control'].includes(c.classification)));
  const compared = agreement + missedDefects + falseAlarms;
  return { ...run, runId: handle.id, results, agreement, missedDefects, falseAlarms, compared, total: results.length,
    unresolved: results.length - compared, untestedBranches, avoidedSteps, timeSavedMs };
}
