import { parsePolicy, projectPolicy, usage } from './evidence-policy';
import { ConflictException } from '@nestjs/common';
import { defaultWidths, viewportProgress } from './viewport-plan';
import { activeBranch, held } from './control';
import { Logger, BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { DataSource, EntityManager, MoreThan } from 'typeorm';
import { ProjectAccessService } from '../projects/project-access.service';
import { QaRun } from './qa-run.entity';
import { automaticDecision } from './reporting';
import { QaFinding } from './finding.entity';
import { RunEvent } from './run-event.entity';
import { Artifacts } from './artifacts';
import type { Measurement } from '../qa-worker/layout-check';
import type { RunState } from './runner';

export type Evidence = {
  origin?: string;
  beforePath?: string;
  afterPath?: string;
  maskProfile?: string;
  elapsedMs?: number;
  captureReason?: string;
  before?: string;
  after?: string;
  sourceState?: string;
  resultState?: string;
  measurement?: Measurement;
  geometry?: { width: number; height: number; x?: number; y?: number };
};
const digest = (v?: string) => (typeof v === 'string' && /^[a-f0-9]{64}$/.test(v) ? v : null);
const errors = new Set([
  'action',
  'console-error',
  'network-error',
  'missing',
  'blocked',
  'denied',
  'storage-full',
  'api-check',
  'unapproved-or-expired',
  'hidden',
  'clipped',
  'disabled',
  'text',
  'viewport',
  'occluded',
  'unstable',
  'expired',
]);

export function safeLocalErrors(codes: string[]) {
  return codes.map((code) => errors.has(code) ? code : 'action');
}

@Injectable()
export class Events {
  constructor(
    private db: DataSource,
    private access: ProjectAccessService,
    private artifacts: Artifacts,
  ) {}
  async evidencePolicy(projectId: string, userId: string) {
    await this.access.assertProjectAccess(userId, projectId);
    return {
      ...await projectPolicy(this.db.manager, projectId),
      usedBytes: await usage(this.db.manager, projectId),
    };
  }

  async setEvidencePolicy(projectId: string, userId: string, input: unknown) {
    await this.access.assertAdmin(userId);
    await this.access.assertProjectAccess(userId, projectId);
    const policy = parsePolicy(input);
    return this.db.transaction(async (tx) => {
      await tx.query(`INSERT INTO qa_evidence_policy(project_id,mode,retention_days,max_bytes)
        VALUES ($1,$2,$3,$4) ON CONFLICT (project_id) DO UPDATE SET
        mode=EXCLUDED.mode, retention_days=EXCLUDED.retention_days, max_bytes=EXCLUDED.max_bytes`,
        [projectId, policy.mode, policy.retentionDays, policy.maxBytes]);
      const usedBytes = await usage(tx, projectId);
      if (policy.maxBytes !== null && usedBytes > policy.maxBytes)
        throw new BadRequestException('Evidence already exceeds this limit');
      return { ...policy, usedBytes };
    });
  }

  async reference(tx: EntityManager, run: QaRun, path: string) {
    const parts = path.split('/');
    if (
      parts.length !== 2 ||
      !parts.every((id) => /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id))
    )
      return;
    const [id, ref] = parts;
    const owner = await tx.findOne(QaRun, {
      where: { id, userId: run.userId, projectId: run.projectId },
    });
    if (!owner) return;
    try {
      const file = await this.artifacts.get(id, ref);
      const chunks: Buffer[] = [];
      for await (const chunk of file.getStream()) chunks.push(chunk);
      return Buffer.concat(chunks).toString('base64');
    } catch {
      Logger.warn('Checkpoint reference unavailable', 'Events');
      return;
    }
  }
  stagePair(tx: EntityManager, run: QaRun, frame: Evidence, outcome: string) {
    return this.artifacts.stagePair(tx, run, frame, outcome);
  }

  async append(
    tx: EntityManager,
    run: QaRun,
    b: RunState['branches'][number],
    outcome: string,
    frame?: Evidence,
    staged?: Awaited<ReturnType<Artifacts['stagePair']>>,
  ) {
    const attempt = b.attempts[b.attempts.length - 1];
    const action = attempt?.action ?? outcome;
    const stepId = attempt?.stepId ?? b.stepId;
    const screen = run.state.revision?.draft.steps.find((s) => s.id === stepId)?.screenId;
    const g = frame?.geometry;
    let geometry = null;
    if (g && [g.width, g.height].every((n) => Number.isInteger(n) && n > 0 && n <= 4096)) {
      const { width, height, x, y } = g;
      geometry = {
        width,
        height,
        ...(['click', 'check'].includes(action) &&
        typeof x === 'number' &&
        typeof y === 'number' &&
        x >= 0 &&
        x <= width &&
        y >= 0 &&
        y <= height
          ? { x: x / width, y: y / height }
          : {}),
      };
    }
    const { before, after, captureReason } = staged ??
      await this.artifacts.stagePair(tx, run, frame, attempt?.diagnosis ? 'failed' : outcome);
    if (attempt?.diagnosis && after) {
      attempt.diagnosis.evidenceRef = after;
      if (b.request) b.request.evidenceRefs = [after];
    }
    if (attempt?.diagnosis && ['failed', 'uncertain', 'decision'].includes(b.status)) {
      const decision = automaticDecision(run, b, attempt);
      await tx.createQueryBuilder().insert().into(QaFinding).values({
        findingId: attempt.diagnosis.findingId,
        runId: run.id,
        status: decision.threshold ? 'queued' : 'deferred',
        audit: {
          decision: 'auto', projectId: run.projectId, userId: run.userId,
          branchId: b.id, classification: attempt.diagnosis.classification,
          reason: attempt.diagnosis.reason, comparison: attempt.comparison, ...decision,
        },
      }).orIgnore().execute();
    }
    const seq = (run.state.lastSeq = (run.state.lastSeq ?? 0) + 1);
    const viewport = b.viewport;
    const measurement = frame?.measurement;
    const browserVersion = typeof measurement?.browserVersion === 'string' &&
      /^\d+(?:\.\d+){1,4}$/.test(measurement.browserVersion) ? measurement.browserVersion : undefined;
    const layout = viewport && action !== 'reset' && attempt && outcome === attempt.result
      ? await this.compare(tx, run, b, stepId, outcome, frame, after, browserVersion)
      : undefined;
    const data = {
      ...(viewport && { viewport: { ...viewport, browserVersion }, layout }),
      version: 1,
      branchId: b.id,
      persona: b.persona,
      stepId,
      screenId: screen,
      action,
      intent: stepId,
      sourceState: digest(frame?.sourceState),
      resultState: digest(frame?.resultState),
      before,
      after: run.state.options.browser === 'local' ? after : after ?? attempt?.diagnosis?.evidenceRef ?? null,
      captureReason,
      elapsedMs: frame?.elapsedMs,
      geometry,
      errors: safeLocalErrors(attempt?.observation?.errors ?? []),
      outcome,
      status: b.status,
      evaluation: attempt?.evaluation,
      comparison: attempt?.comparison,
      verdict: attempt?.verdict,
      diagnosis: attempt?.diagnosis,
      usage: { cost: attempt?.cost ?? 0 },
      at: Date.now(),
    };
    await tx.save(RunEvent, { runId: run.id, seq, attemptId: randomUUID(), data });
    return { before, after, captureReason };
  }
  private async compare(
    tx: EntityManager, run: QaRun, b: RunState['branches'][number], stepId: string,
    outcome: string, frame: Evidence | undefined, after: string | null, browserVersion?: string,
  ) {
    const { width, height, deviceScaleFactor, locale, browser, zoom, setupRef } = b.viewport!;
    const key = createHash('sha256').update(JSON.stringify([
      run.state.revision?.workflowId, stepId, b.persona, run.state.environment.id,
      width, height, deviceScaleFactor, locale, browser, browserVersion, zoom, setupRef,
    ])).digest('hex');
    const raw = frame?.measurement?.findings;
    const valid = Array.isArray(raw) && raw.length <= 128 && raw.every(f =>
      f && ['overflow','clipped','obstructed','keyboard','visibility','wrapping'].includes(f.kind) &&
      typeof f.target === 'string' && /^(document|(required|control)-\d{1,8})$/.test(f.target) &&
      Number.isSafeInteger(f.expected) && Number.isSafeInteger(f.actual) && f.expected !== f.actual);
    const findings = valid ? raw.map(({kind,target,expected,actual}) =>
      ({stepId,width,kind,target,expected,actual,evidenceRef:after})) : [];
    const image = after && frame?.after ? Buffer.from(frame.after, 'base64') : undefined;
    const digest = valid && browserVersion && outcome === 'passed' &&
      frame?.geometry?.width === width && frame.geometry.height === height &&
      image && image.length >= 24 && image.readUInt32BE(16) === width && image.readUInt32BE(20) === height
      ? createHash('sha256').update(image).digest('hex') : undefined;
    const baseline = browserVersion && await this.artifacts.baseline(tx,run.projectId,key);
    const status = findings.length ? 'failed' : !digest || !baseline?.available ? 'review' :
      digest === baseline.digest ? 'passed' : 'changed';
    return {
      key, digest, status, findings, baselineRevision:baseline?.revision ?? 0,
      ...(baseline?.available && { baselineRunId:baseline.run_id, baselineRef:baseline.ref }),
    };
  }

  // Check project access before opening the transaction. Checking inside it needs a second
  // connection, and enough requests at once then block the whole pool.
  private async owner(tx: EntityManager, projectId: string, userId: string, id: string) {
    const run = await tx.findOne(QaRun, {
      where: { id, projectId, userId },
      lock: { mode: 'pessimistic_read' },
    });
    if (!run) throw new NotFoundException();
    return run;
  }
  async preset(project: string, user: string) {
    await this.access.assertProjectAccess(user, project);
    const [row] = await this.db.query(
      'SELECT widths,discover FROM qa_viewport_presets WHERE project_id=$1',
      [project],
    );
    return row ?? { widths: defaultWidths, discover: false };
  }

  async savePreset(project: string, user: string, input: { widths: number[]; discover: boolean }) {
    await this.access.assertProjectAccess(user, project);
    await this.access.assertAdmin(user);
    if (
      !Array.isArray(input?.widths) ||
      !input.widths.length ||
      input.widths.length > 32 ||
      !input.widths.every((w) => Number.isInteger(w) && w >= 1 && w <= 4096) ||
      typeof input.discover !== 'boolean'
    )
      throw new BadRequestException('Invalid viewport preset');
    const widths = [...new Set(input.widths)].sort((a, b) => a - b);
    await this.db.query(
      `INSERT INTO qa_viewport_presets(project_id,widths,discover) VALUES ($1,$2,$3)
       ON CONFLICT(project_id) DO UPDATE SET widths=excluded.widths,discover=excluded.discover`,
      [project, widths, input.discover],
    );
    return { widths, discover: input.discover };
  }

  async approveBaseline(project: string, user: string, id: string, seq: number, expected: number) {
    if (!Number.isSafeInteger(seq) || seq < 1 || seq > 2147483647 ||
        !Number.isSafeInteger(expected) || expected < 0)
      throw new BadRequestException();
    await this.access.assertProjectAccess(user, project);
    await this.access.assertAdmin(user);
    return this.db.transaction(async (tx) => {
      await this.owner(tx, project, user, id);
      const event = await tx.findOneBy(RunEvent, { runId: id, seq });
      const layout = event?.data.layout as { key: string; digest: string; findings: unknown[];
        baselineRevision: number } | undefined;
      const ref = event?.data.after;
      if (!layout || !digest(layout.key) || !digest(layout.digest) ||
          !Array.isArray(layout.findings) || layout.findings.length || !ref ||
          event?.data.outcome !== 'passed')
        throw new BadRequestException('No eligible layout');
      if (expected !== layout.baselineRevision) throw new ConflictException();
      // The unique revision also guards the first approval when no baseline exists yet.
      const [saved] = await tx.query(
        `INSERT INTO qa_layout_baselines(project_id,key,revision,run_id,ref,digest,approved_by)
         SELECT $1,$2,$3,$4,$5,$6,$7 FROM qa_run_artifacts
         WHERE run_id=$4 AND ref=$5 AND expires>now()
           AND COALESCE((SELECT MAX(revision) FROM qa_layout_baselines
                         WHERE project_id=$1 AND key=$2),0)=$8
         ON CONFLICT DO NOTHING RETURNING revision`,
        [project, layout.key, expected + 1, id, ref, layout.digest, user, expected],
      );
      if (!saved) throw new ConflictException('Stale baseline or expired evidence');
      return saved;
    });
  }

  async summaries(projectId: string, userId: string) {
    const { organizationId } = await this.access.assertProjectAccess(userId, projectId);
    const runs = await this.db.getRepository(QaRun).find({
      where: { projectId, userId },
      order: { createdAt: 'DESC', id: 'DESC' },
      take: 10,
    });
    return runs.map(({ id: runId, active, state }) => {
      const { revision, control } = state;
      const branch = activeBranch(state);
      const steps = revision?.draft.steps;
      const step = steps ? steps.findIndex((s) => s.id === branch.stepId) + 1 : 0;
      const current = step || state.lastSeq || 0;
      const query = new URLSearchParams({ view: 'live', run: runId });
      if (revision) {
        query.set('workflow', revision.workflowId);
        query.set('revision', String(revision.revision));
      }
      let status: string = branch.status;
      if (state.branches.some((b) => b.status === 'stopped')) status = 'stopped';
      else if (active) {
        if (held(control)) status = 'takeover';
        else if (control?.paused) status = branch.lease ? 'pausing' : 'paused';
        else status = 'running';
      }
      return {
        runId,
        projectId,
        name: revision?.draft.journey || 'QA',
        state: status,
        progress: steps ? current + '/' + steps.length : String(current),
        webUrl: '/organizations/' + encodeURIComponent(organizationId) + '/projects/' +
          encodeURIComponent(projectId) + '/workflows?' + query,
      };
    });
  }

  async read(projectId: string, userId: string, id: string, after?: number) {
    if (after !== undefined && (!Number.isSafeInteger(after) || after < 0))
      throw new BadRequestException();
    await this.access.assertProjectAccess(userId, projectId);
    return this.db.transaction(async (tx) => {
      const { state, createdAt, active } = await this.owner(tx, projectId, userId, id);
      const lastSeq = state.lastSeq ?? 0;
      const rows = await tx.find(RunEvent, {
        where: { runId: id, seq: MoreThan(after ?? 0) },
        order: { seq: 'ASC' },
      });
      const events = rows.map(({ seq, attemptId, data }) => ({
        ...data,
        seq,
        attemptId,
        runId: id,
      }));
      const reload =
        lastSeq !== (after ?? 0) + events.length ||
        events.some((e, i) => e.seq !== (after ?? 0) + i + 1);
      return {
        lastSeq,
        reload,
        events: reload ? [] : events,
        state:
          after === undefined || events.length > 0
            ? {
                runId: id,
                revisionId: state.revision?.id,
                workflowId: state.revision?.workflowId,
                revision: state.revision?.revision,
                viewportPlan: viewportProgress(state),
                environmentRef: state.environment.id,
                startedAt: createdAt?.getTime(),
                active,
                clefCalls: state.branches.reduce(
                  (sum, b) =>
                    sum + b.attempts.filter((a) => a.evaluation?.status === 'available' && !a.evaluation.cached).length,
                  0,
                ),
                build: state.environment.deployedBuild,
                ...state.options,
                cost: state.cost,
                branches: state.branches.map(({ id, persona, status, stepId, seq, viewport }) => ({
                  viewport,
                  id,
                  persona,
                  status,
                  stepId,
                  seq,
                })),
              }
            : undefined,
      };
    });
  }
  async artifact(projectId: string, userId: string, id: string, ref: string) {
    if (['run.json', 'trace.json', 'screens.json', 'findings.json'].includes(ref)) {
      const { events, state } = await this.read(projectId, userId, id);
      if (ref === 'run.json')
        return {
          version: 1,
          ...state,
          personas: state!.branches.map((b) => b.persona),
          usage: { cost: state!.cost },
          modelIds: [
            ...new Set(
              (events as { evaluation?: { modelId: string } }[]).flatMap((e) =>
                e.evaluation ? [e.evaluation.modelId] : [],
              ),
            ),
          ],
        };
      if (ref === 'trace.json') return events;
      const trace: Record<string, unknown>[] = events;
      if (ref === 'screens.json')
        return trace.map((e) => ({
          viewport: e.viewport,
          pageId: e.screenId ?? e.stepId,
          stateId: e.resultState,
          ref: e.after,
        }));
      const layoutFindings = trace.flatMap(e => (e.layout as { findings: unknown[] } | undefined)?.findings ?? []);
      return [...layoutFindings, ...trace
        .filter((e) => e.status === 'failed' || e.status === 'uncertain')
        .map((e) => ({
          assertion: e.stepId,
          evaluation: e.evaluation,
          diagnosis: e.diagnosis,
          observation: e.errors,
          evidence: e.after,
          reviewStatus: 'pending',
        }))];
    }
    await this.access.assertProjectAccess(userId, projectId);
    await this.db.transaction((tx) => this.owner(tx, projectId, userId, id));
    if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(ref)) throw new NotFoundException();
    return this.artifacts.get(id, ref);
  }
}
