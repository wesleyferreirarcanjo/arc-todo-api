import { Injectable, Logger, MessageEvent } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { Observable, merge, timer } from 'rxjs';
import { concatMap, filter, map } from 'rxjs/operators';
import { DataSource, EntityManager, In, IsNull, Not } from 'typeorm';
import { AgentRun } from '../agent-runs/agent-run.entity';
import { AgentRunsEventsService, type RunEvent } from '../agent-runs/agent-runs-events.service';
import { hashSignalKey, messageText, takeUndelivered, toRunOut, type AgentRunMessage } from '../agent-runs/agent-runs.util';
import { formatTaskDisplayId } from '../common/utils/acronym.util';
import { appError } from '../errors/app-errors';
import { Project } from '../projects/project.entity';
import { ProjectAccessService } from '../projects/project-access.service';
import { ProjectsService } from '../projects/projects.service';
import { heartbeatSseMessage, SSE_HEARTBEAT_MS } from '../qa-queue/qa-queue-sse.util';
import { Task } from '../tasks/task.entity';
import { TaskStatus } from '../tasks/task.enums';
import { User } from '../users/user.entity';
import type { ReportJobDto, TakeJobDto } from './dto/goal-job.dto';
import { applyStop, releaseHolds, ruleHolds, withJobTitles } from './goal-hold';
import { assertOnGoals } from './on-goals';
import { HOLD_MS, isHeld, meets, nextJob, STOPPED_REASON } from './goal-jobs.util';
import { goalAndSteps } from './goal-links.service';
import { GoalLine } from './goal-line.entity';
import { GoalNeed } from './goal-need.entity';
import { GoalNote } from './goal-note.entity';
import { Goal, Job, Line, Note, Rule, toGoal, toJob } from './goal-view.util';
import { GoalsEventsService, type GoalsEvent } from './goals-events.service';
import { attachmentsOf, GoalsService, type Moved } from './goals.service';
import { NeedsService, type Asked } from './needs.service';
import { SystemRule } from './system-rule.entity';

export type Caller = { id: string; username: string };

type Context = {
  lines: Line[];
  rules: Rule[];
  notes: Note[];
  agreement: Goal['agreement'];
  learned: Goal['learned'];
  run_id: string;
};

/** `signal` is the key the agent's computer sends its signs with. */
export type TakeResult =
  | (Context & { job: Job; signal: string })
  | (Context & { check: true; signal: string })
  | { none: string; holder?: string; for?: string[] };

export type ReportResult = {
  run_id: string;
  state: ReportJobDto['state'];
  messages?: Array<{ id: string; kind: AgentRunMessage['kind']; body?: string }>;
};

/** `others` are runs the call changed besides the caller's. */
type Changed = { run: AgentRun; goal: Task; moved: Moved[]; asked?: Asked; others?: AgentRun[] };

/** The agent's name, plus the label of a helper. It signs notes and proofs. */
function agentOf(run: Pick<AgentRun, 'agentName' | 'label'>): string {
  return run.label ? `${run.agentName} (${run.label})` : run.agentName;
}

@Injectable()
export class GoalJobsService {
  private readonly logger = new Logger(GoalJobsService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly projects: ProjectsService,
    private readonly access: ProjectAccessService,
    private readonly goals: GoalsService,
    private readonly events: GoalsEventsService,
    private readonly runEvents: AgentRunsEventsService,
    private readonly needs: NeedsService,
  ) {}

  /** Holds one job, or the second check, for the caller's run. */
  async take(user: Caller, orgId: string, projectId: string, goalId: string, dto: TakeJobDto): Promise<TakeResult> {
    const project = await this.projects.findOne(user.id, orgId, projectId);
    assertOnGoals(project);
    const { result, changed } = await this.locked(projectId, async (manager) => {
      const goal = await this.goals.goalRow(manager, projectId, goalId);
      const run = await this.runFor(manager, user.id, projectId, dto);
      const changed: Changed = { run, goal, moved: [], others: [] };
      const none = (reason: string, more: object = {}) => ({ result: { none: reason, ...more } as TakeResult, changed });

      if (goal.goalStage === 'done') return none('done');
      if (goal.goalStage !== 'ready' && goal.goalStage !== 'running') return none('not_ready');
      const stops = await this.deliverExpiredStops(manager, goal);
      if (stops.length) {
        changed.others!.push(...stops);
        return none('stopped');
      }
      if (goal.stopped) return none('stopped');

      const now = new Date();
      const rows = () =>
        manager.find(Task, { where: { parentTaskId: goal.id }, order: { createdAt: 'ASC', taskNumber: 'ASC' } });
      let jobs = await rows();

      // A run holds one job at a time, so two helpers that share a run never share a job.
      const wanted = dto.check ? goal.id : dto.job_id;
      const holding = await manager
        .createQueryBuilder(Task, 'task')
        .where('task.heldByRunId = :run AND task.heldUntil > now() AND task.goalStage <> :done', {
          run: run.id,
          done: 'done',
        })
        .getOne();
      // A finished check keeps no hold, and a goal row is only held by its check.
      if (holding && holding.id !== wanted) {
        if (run.state !== 'stuck' && run.state !== 'needs_you') {
          const owner = await manager.findOneByOrFail(Project, { id: holding.projectId });
          throw appError(
            'JOB_ALREADY_HOLDING',
            `You already hold ${formatTaskDisplayId(owner.acronym, holding.taskNumber)}. Report it before you take another, or give each helper its own agent_label.`,
            { jobId: holding.id },
          );
        }
        await releaseHolds(manager, run.id);
        jobs = await rows();
      }

      if (dto.check) {
        if (run.builtGoalIds.includes(goal.id)) return none('built_by_you');
        if (!jobs.length || jobs.some((job) => job.goalStage !== 'done')) return none('not_built');
        if (!(await this.hold(manager, goal.id, run.id, false))) {
          return none('all_held', { holder: await this.holderOf(manager, [goal]) });
        }
        const signal = await this.startRun(manager, run, goal.id, goal.id);
        return { result: { check: true as const, run_id: run.id, signal, ...(await this.context(manager, project, goal, jobs)) }, changed };
      }

      // A goal saved without jobs gets one, named like the goal.
      if (!jobs.length) {
        await this.goals.addJobs(manager, user.id, orgId, goal, [{ title: goal.title }]);
        jobs = await rows();
      }

      const waitsFor = await this.waitsFor(manager, project, goal);
      const others = jobs.filter((job) => job.goalStage !== 'done' && isHeld(job, now) && job.heldByRunId !== run.id);
      const elsewhere = await this.heldElsewhere(manager, goal);
      // Two goals that touch the same files are never worked on at the same time: such a step is passed over.
      const heldTouches = [...others.flatMap((job) => job.touches), ...elsewhere.touches];
      // Nor is a rule changed by two goals at once.
      const ruled = await ruleHolds(manager, goal);
      const heldRules = [...ruled.keys()];
      let found: Task | string;
      if (dto.job_id) {
        const job = jobs.find((row) => row.id === dto.job_id);
        if (!job) throw appError('GOAL_NOT_FOUND');
        if (job.goalStage === 'done') return none('done');
        // Asking again for the job this run already holds is fine.
        const row = job.heldByRunId === run.id ? ({ ...job, heldByRunId: null } as Task) : job;
        const free = nextJob({ stopped: false, waitsFor }, [row], heldTouches, now, jobs, heldRules);
        found = typeof free === 'string' ? free : job;
      } else {
        // A job this run just gave up as stuck is not picked again for it.
        const left = holding ? jobs.filter((job) => job.id !== holding.id) : jobs;
        found = nextJob({ stopped: false, waitsFor }, left, heldTouches, now, jobs, heldRules);
      }
      // What the goal itself touches counts for each of its steps.
      if (typeof found !== 'string' && meets(goal.touches ?? [], elsewhere.touches)) found = 'touches';
      if (typeof found === 'string') {
        if (found === 'waits') return none(found, { for: waitsFor });
        const waiting = jobs.filter((job) =>
          dto.job_id ? job.id === dto.job_id : job.goalStage !== 'done' && !isHeld(job, now),
        );
        if (found === 'rule_held') {
          const owners = waiting.flatMap((job) => job.jobRules).flatMap((rule) => ruled.get(rule) ?? []);
          return none(found, { for: [...new Set(owners)].map((number) => formatTaskDisplayId(project.acronym, number)) });
        }
        if (found === 'step_waits') {
          return none(found, { for: [...new Set(waiting.flatMap((job) => toJob(job, project.acronym, jobs).waitsFor))] });
        }
        if (found === 'all_held') return none(found, { holder: await this.holderOf(manager, others) });
        if (found === 'touches') {
          const mine = jobs.filter((job) => job.goalStage !== 'done' && !others.includes(job)).flatMap((job) => job.touches ?? []);
          const near = [...others, ...elsewhere.jobs].filter((job) => meets(job.touches ?? [], [...(goal.touches ?? []), ...mine]));
          return none(found, { holder: await this.holderOf(manager, near.length ? near : elsewhere.jobs) });
        }
        return none(found);
      }

      const previous = found.heldByRunId;
      // One conditional write decides who holds the job.
      if (!(await this.hold(manager, found.id, run.id, true))) return none('all_held');
      if (previous && previous !== run.id) {
        const silent = await this.takeOver(manager, goal, found, previous);
        if (silent) changed.others!.push(silent);
      }
      const signal = await this.startRun(manager, run, goal.id, found.id);

      const unstarted = !goal.goalStartedAt;
      goal.goalStartedAt ??= now;
      if (goal.goalStage === 'ready') {
        const before = goal.status;
        await this.goals.applyStage(manager, goal, 'running');
        await manager.save(goal);
        if (goal.status !== before) changed.moved.push({ task: goal, previous: before });
      } else if (unstarted) {
        // Only this column: the row read above can be older than a hold given back since.
        await manager.update(Task, goal.id, { goalStartedAt: now });
      }
      const job = await manager.findOneByOrFail(Task, { id: found.id });
      return {
        result: { job: toJob(job, project.acronym, jobs, await attachmentsOf(manager, [job.id])), run_id: run.id, signal, ...(await this.context(manager, project, goal, jobs)) },
        changed,
      };
    });

    await this.publish(user, orgId, project, changed);
    return result;
  }

  /** A step, a proof, a note, or the end of a job. Only the run that holds it may report. */
  async report(user: Caller, orgId: string, projectId: string, goalId: string, dto: ReportJobDto): Promise<ReportResult> {
    const project = await this.projects.findOne(user.id, orgId, projectId);
    assertOnGoals(project);
    const { delivered, changed } = await this.locked(projectId, async (manager) => {
      const run = await manager.findOne(AgentRun, {
        where: { id: dto.run_id, projectId, userId: user.id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!run) throw appError('JOB_NOT_HELD');
      const goal = await this.goals.goalRow(manager, projectId, goalId);
      const check = dto.job_id === goal.id;
      const job = check ? goal : await manager.findOneBy(Task, { id: dto.job_id, parentTaskId: goal.id });
      if (!job) throw appError('GOAL_NOT_FOUND');
      const farewell = await this.assertHolds(manager, run, goal, job);

      const changed: Changed = { run, goal, moved: [] };
      const agent = agentOf(run);
      const finished = dto.state === 'done';

      if (finished && !check && !dto.commit && [job.category, goal.category].includes('coding')) {
        throw appError('JOB_COMMIT_REQUIRED');
      }
      if (dto.proof) {
        const line = await manager.findOneBy(GoalLine, { id: dto.proof.line_id, taskId: goal.id });
        if (!line) throw appError('JOB_LINE_UNKNOWN');
        // A check that calls a line false opens it below; any other proof closes it.
        if (!(check && dto.state === 'stuck')) {
          const { text, url, evidenceId } = dto.proof;
          await manager.update(GoalLine, line.id, { done: true, proof: { text, url, evidenceId, by: agent } });
        }
      }

      run.state = dto.state;
      // A stopped run keeps its mark, so a second last note is taken too.
      run.reason = farewell && !finished ? STOPPED_REASON : (dto.reason ?? null);
      run.step = dto.step ?? (dto.step_at !== undefined ? (dto.steps ?? job.jobSteps)[dto.step_at] : undefined) ?? run.step;
      run.lastSeenAt = new Date();
      run.endedAt = null;
      run.endKind = null;
      run.lastTool = 'report_job';
      run.taskId = goal.id;

      if (!check && (dto.steps || dto.step_at !== undefined)) {
        await manager.query('UPDATE tasks SET job_steps=$2::jsonb, job_step_at=$3 WHERE id=$1', [
          job.id,
          JSON.stringify(dto.steps ?? job.jobSteps),
          dto.step_at ?? job.jobStepAt,
        ]);
      }
      const commit = finished && !check ? dto.commit : undefined;
      if (dto.note || commit) {
        const body = dto.note
          ? { ...dto.note, ...(commit && !dto.note.code && { code: commit }) }
          : { done: `Finished: ${job.title}`.slice(0, 1000), next: '', code: commit };
        await this.addNote(manager, goal.id, agent, body);
      }
      for (const note of dto.learned ?? []) {
        await this.addNote(manager, goal.id, agent, { ...note, state: 'unchecked', runId: run.id }, 'learned');
      }
      if (dto.checked?.length) await this.judge(manager, run, goal, check, dto.checked);
      if (check && finished && (await this.unchecked(manager, goal.id))) throw appError('JOB_NOTE_UNCHECKED');

      if (commit) {
        const before = goal.status;
        if (await this.needs.dropStaleApproval(manager, goal, commit) && goal.status !== before) {
          changed.moved.push({ task: goal, previous: before });
        }
      }

      if (check && dto.state === 'stuck') {
        await this.rejectCheck(manager, run, goal, dto, agent);
      } else if (finished) {
        if (!check) {
          await manager.query(
            `UPDATE tasks SET goal_stage='done', status='done', held_by_run_id=NULL, held_until=NULL, updated_at=now() WHERE id=$1`,
            [job.id],
          );
          if (!run.builtGoalIds.includes(goal.id)) run.builtGoalIds = [...run.builtGoalIds, goal.id];
        } else {
          await releaseHolds(manager, run.id);
        }
        run.jobId = null;
        // Only a small goal is finished by its builder; the others wait for the second check.
        if (check || goal.goalSize === 'small') await this.finishIfProved(manager, goal.id, agent, changed);
      } else {
        await manager.query(
          `UPDATE tasks SET held_until = now() + $3 * interval '1 millisecond' WHERE id=$1 AND held_by_run_id=$2`,
          [job.id, run.id, HOLD_MS],
        );
      }

      const taken = takeUndelivered(run.messages, new Date());
      run.messages = taken.messages;
      if (taken.delivered.some((message) => message.kind === 'stop')) {
        await applyStop(manager, run, goal.id, agent, !!dto.note);
      }
      await manager.save(run);
      return { delivered: taken.delivered, changed };
    });

    await this.publish(user, orgId, project, changed);
    return {
      run_id: dto.run_id,
      state: dto.state,
      ...(delivered.length && {
        messages: delivered.map((m) => ({ id: m.id, kind: m.kind, body: messageText(m) })),
      }),
    };
  }

  /** `GET /goals/stream`: every change in every project the person can read, in order. */
  stream(userId: string): Observable<MessageEvent> {
    const changes$ = merge(this.events.events$, this.runEvents.all$).pipe(
      concatMap((event) => this.toMessage(userId, event)),
      filter((message): message is MessageEvent => message !== null),
    );
    const heartbeat$ = timer(0, SSE_HEARTBEAT_MS).pipe(map(() => heartbeatSseMessage() as MessageEvent));
    return merge(changes$, heartbeat$);
  }

  /** Null when the person cannot read the project, checked on every event. */
  private async toMessage(userId: string, event: GoalsEvent | RunEvent): Promise<MessageEvent | null> {
    try {
      const projectId = 'run' in event ? event.run.projectId : event.projectId;
      const project = await this.access.assertProjectAccess(userId, projectId);
      if ('run' in event) return { type: 'run', data: toRunOut(event.run, event.ownerName, userId) };
      if (event.type === 'need') return { type: 'need', data: event.data };
      if (event.type === 'idea') return { type: 'idea', data: event };
      const goal = await this.dataSource.manager.findOneBy(Task, { id: event.goalId, projectId });
      // It became a step of a module, or Undo took it back: no card any more.
      if (!goal || goal.parentTaskId) return { type: 'gone', data: { id: event.goalId, projectId } };
      const [card] = await this.goals.cards([goal], [project]);
      return { type: 'goal', data: card };
    } catch (error) {
      this.logger.debug(`goal event not sent: ${(error as Error).message}`);
      return null;
    }
  }

  /** One writer per project, as the goal saves: takes and reports never cross. */
  private locked<T>(projectId: string, work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(async (manager) => {
      await manager.query('SELECT id FROM projects WHERE id=$1 FOR NO KEY UPDATE', [projectId]);
      return work(manager);
    });
  }

  /** One run for each helper: MCP session, agent name and label. */
  private async runFor(manager: EntityManager, userId: string, projectId: string, dto: TakeJobDto): Promise<AgentRun> {
    const label = dto.agent_label?.trim() ?? '';
    const [{ id }] = await manager.query(
      `INSERT INTO agent_runs (user_id, project_id, mcp_session_id, agent_name, label, last_tool, started_at, last_seen_at)
       VALUES ($1, $2, $3, $4, $5, 'take_job', now(), now())
       ON CONFLICT (user_id, mcp_session_id, project_id, agent_name, label)
       DO UPDATE SET last_seen_at = now(), ended_at = NULL, end_kind = NULL, last_tool = 'take_job'
       RETURNING id`,
      [userId, projectId, dto.mcp_session_id, dto.agent_name, label],
    );
    return manager.findOneOrFail(AgentRun, { where: { id }, lock: { mode: 'pessimistic_write' } });
  }

  /** Returns the new signal key of the run; the one before stops working. */
  private async startRun(manager: EntityManager, run: AgentRun, goalId: string, jobId: string): Promise<string> {
    const key = randomBytes(32).toString('base64url');
    Object.assign(run, { taskId: goalId, jobId, state: 'working', step: null, reason: null });
    Object.assign(run, { signalHash: hashSignalKey(key), signalSeq: null, signalAt: null, endedAt: null, endKind: null });
    await manager.save(run);
    return key;
  }

  /** False when another run holds the row. */
  private async hold(manager: EntityManager, id: string, runId: string, start: boolean): Promise<boolean> {
    const [rows] = await manager.query(
      `UPDATE tasks SET held_by_run_id=$2, held_until = now() + $3 * interval '1 millisecond'
         ${start ? `, goal_stage='running', status='in_progress'` : ''}
       WHERE id=$1 AND (held_until IS NULL OR held_until < now() OR held_by_run_id=$2)
       RETURNING id`,
      [id, runId, HOLD_MS],
    );
    return rows.length > 0;
  }

  /** The job came from a silent agent: its note stays, and one is written when it left none. */
  private async takeOver(manager: EntityManager, goal: Task, job: Task, previousId: string) {
    const previous = await manager.findOneBy(AgentRun, { id: previousId });
    if (!previous) return null;
    await manager.update(AgentRun, previous.id, { jobId: null });
    previous.jobId = null;
    const agent = agentOf(previous);
    if (await manager.existsBy(GoalNote, { taskId: goal.id, agent, kind: Not('learned') })) return previous;
    const step = job.jobStepAt === null ? '' : ` It was at step ${job.jobStepAt + 1}: ${job.jobSteps[job.jobStepAt] ?? ''}`;
    await this.addNote(manager, goal.id, agent, {
      done: `The agent stopped answering without a note.${step}`.slice(0, 1000),
      next: 'Check what was already done before doing it again.',
    });
    return previous;
  }

  /** A Stop for an agent that never called again takes effect when another agent asks. */
  private async deliverExpiredStops(manager: EntityManager, goal: Task): Promise<AgentRun[]> {
    const rows = await manager
      .createQueryBuilder(Task, 'task')
      .where('(task.id = :goal OR task.parentTaskId = :goal) AND task.heldUntil < now()', { goal: goal.id })
      .getMany();
    const stopped: AgentRun[] = [];
    for (const id of new Set(rows.flatMap((row) => row.heldByRunId ?? []))) {
      const run = await manager.findOne(AgentRun, { where: { id }, lock: { mode: 'pessimistic_write' } });
      if (!run?.messages.some((m) => m.kind === 'stop' && m.delivered_at === null)) continue;
      run.messages = takeUndelivered(run.messages, new Date()).messages;
      const agent = agentOf(run);
      const noted = await manager.existsBy(GoalNote, { taskId: goal.id, agent, kind: Not('learned') });
      await applyStop(manager, run, goal.id, agent, noted);
      await manager.save(run);
      stopped.push(run);
    }
    return stopped;
  }

  private async holderOf(manager: EntityManager, rows: Task[]): Promise<string | undefined> {
    const ids = rows.flatMap((row) => row.heldByRunId ?? []);
    const runs = ids.length ? await manager.findBy(AgentRun, { id: In(ids) }) : [];
    return runs.map(agentOf).join(', ') || undefined;
  }

  private async assertHolds(manager: EntityManager, run: AgentRun, goal: Task, job: Task): Promise<boolean> {
    // After a delivered Stop the agent still writes its note, while nobody else can take the job.
    const farewell = !job.heldByRunId && run.jobId === job.id && run.reason === STOPPED_REASON && goal.stopped;
    if (farewell) return true;
    if (job.heldByRunId !== run.id) throw appError('JOB_NOT_HELD');
    if (isHeld(job, new Date()) || job.id === goal.id) return false;
    // The hold ran out and nobody took the job: still fine unless its files went to someone else.
    const siblings = await manager.findBy(Task, { parentTaskId: goal.id });
    const taken = siblings.some(
      (other) => other.id !== job.id && other.goalStage !== 'done' && isHeld(other, new Date()) && meets(other.touches, job.touches),
    );
    if (
      taken ||
      meets([...(goal.touches ?? []), ...(job.touches ?? [])], (await this.heldElsewhere(manager, goal)).touches) ||
      meets(job.jobRules ?? [], [...(await ruleHolds(manager, goal)).keys()])
    ) {
      throw appError('JOB_NOT_HELD');
    }
    return false;
  }

  /** The held jobs of the project's other goals, and the files they and their goals touch. */
  private async heldElsewhere(manager: EntityManager, goal: Task): Promise<{ jobs: Task[]; touches: string[] }> {
    const jobs = await manager
      .createQueryBuilder(Task, 'task')
      .where(
        `task.projectId = :project AND task.parentTaskId <> :goal AND task.heldUntil > now() AND task.goalStage <> 'done'`,
        { project: goal.projectId, goal: goal.id },
      )
      .getMany();
    const goals = jobs.length ? await manager.findBy(Task, { id: In(jobs.map((job) => job.parentTaskId)) }) : [];
    return { jobs, touches: [...jobs, ...goals].flatMap((row) => row.touches ?? []) };
  }

  /** The second check's word on each learned note: never from the run that wrote it or built the goal. */
  private async judge(
    manager: EntityManager,
    run: AgentRun,
    goal: Task,
    check: boolean,
    verdicts: NonNullable<ReportJobDto['checked']>,
  ) {
    if (!check || run.builtGoalIds.includes(goal.id)) throw appError('JOB_VERDICT_REFUSED');
    for (const { id, ok, why } of verdicts) {
      const note = await manager.findOneBy(GoalNote, { id, taskId: goal.id, kind: 'learned' });
      if (!note) throw appError('JOB_NOTE_UNKNOWN');
      if (note.body.runId === run.id) throw appError('JOB_VERDICT_REFUSED');
      note.body = { ...note.body, state: ok ? 'checked' : 'refused', why: why ?? null };
      await manager.save(note);
    }
  }

  private unchecked(manager: EntityManager, goalId: string): Promise<boolean> {
    return manager.createQueryBuilder(GoalNote, 'note')
      .where(`note.taskId = :goalId AND note.kind = 'learned' AND note.body->>'state' = 'unchecked'`, { goalId })
      .getExists();
  }

  /** The check found a false line: it opens again and the last job waits with that note. */
  private async rejectCheck(
    manager: EntityManager,
    run: AgentRun,
    goal: Task,
    dto: ReportJobDto,
    agent: string,
  ) {
    const lines = await manager.find(GoalLine, { where: { taskId: goal.id }, order: { position: 'ASC' } });
    const reason = dto.reason?.trim() || 'The second check failed.';
    // The goals skill names the line as "Line <n>: what happened", counted from 1.
    const number = /^\s*line\s+(\d+)/i.exec(reason)?.[1];
    const line = dto.proof ? lines.find((row) => row.id === dto.proof!.line_id) : number ? lines[Number(number) - 1] : undefined;
    if (line) await manager.update(GoalLine, line.id, { done: false, proof: null });
    const jobs = await manager.find(Task, {
      where: { parentTaskId: goal.id },
      order: { createdAt: 'ASC', taskNumber: 'ASC' },
    });
    const last = jobs[jobs.length - 1];
    if (last) {
      await manager.query(`UPDATE tasks SET goal_stage='ready', status='todo', job_step_at=NULL WHERE id=$1`, [last.id]);
    }
    await this.addNote(manager, goal.id, agent, {
      done: 'Second check: a line is false.',
      next: reason.slice(0, 1000),
    });
    await releaseHolds(manager, run.id);
    run.jobId = null;
  }

  /**
   * Done when every line is proved, no question is open and every learned note is checked.
   * A goal with something to look at asks for the approval instead.
   */
  private async finishIfProved(manager: EntityManager, goalId: string, agent: string, changed: Changed) {
    const goal = await manager.findOneByOrFail(Task, { id: goalId });
    if (goal.goalStage === 'done') return;
    const [openJobs, openLines, openNeed, openNote] = await Promise.all([
      manager.createQueryBuilder(Task, 'task')
        .where('task.parentTaskId = :goalId AND task.goalStage <> :done', { goalId, done: 'done' })
        .getCount(),
      manager.countBy(GoalLine, { taskId: goalId, done: false }),
      manager.existsBy(GoalNeed, { taskId: goalId, state: 'open' }),
      this.unchecked(manager, goalId),
    ]);
    if (openJobs || openLines || openNeed || openNote) return;
    const previous = goal.status;
    const asked = await this.needs.askApproval(manager, goal, agent);
    if (asked) changed.asked = asked;
    else {
      await this.goals.applyStage(manager, goal, 'done');
      await manager.save(goal);
    }
    if (goal.status !== previous) changed.moved.push({ task: goal, previous });
  }

  private async addNote(
    manager: EntityManager,
    taskId: string,
    agent: string,
    body: object,
    kind: GoalNote['kind'] = 'handoff',
  ) {
    await manager.save(manager.create(GoalNote, { taskId, kind, agent, body: { ...body } as Record<string, unknown> }));
  }

  private async waitsFor(manager: EntityManager, project: Project, goal: Task): Promise<string[]> {
    if (!goal.afterIds?.length) return [];
    const targets = await manager.findBy(Task, { id: In(goal.afterIds), projectId: project.id });
    return targets
      .filter((target) => target.goalStage !== 'done')
      .map((target) => formatTaskDisplayId(project.acronym, target.taskNumber));
  }

  /** What an agent reads with its job, in the shapes of the goal routes. */
  private async context(manager: EntityManager, project: Project, goal: Task, jobs: Task[]) {
    const where = { taskId: goal.id };
    const all = { taskId: In(await goalAndSteps(manager, goal.id)) };
    const [lines, notes, rules] = await Promise.all([
      manager.find(GoalLine, { where, order: { position: 'ASC' } }),
      manager.find(GoalNote, { where: all, order: { createdAt: 'ASC' } }),
      manager.find(SystemRule, {
        where: [
          { projectId: project.id, systemId: IsNull(), active: true },
          ...(goal.systemId ? [{ projectId: project.id, systemId: goal.systemId, active: true }] : []),
        ],
        order: { createdAt: 'ASC' },
      }),
    ]);
    const view = toGoal(goal, {
      acronym: project.acronym,
      jobs,
      lines,
      needs: [],
      notes,
      links: [],
      rules,
      waitsFor: [],
      hasComments: false,
      hasEvidence: false,
    });
    // The agent now has these answers and rules: they can no longer be undone.
    await this.needs.markRead({ id: goal.id, rules: view.rules }, manager);
    return {
      lines: view.lines,
      rules: view.rules,
      notes: view.notes,
      agreement: view.agreement,
      // A refused note goes no further.
      learned: view.learned.filter((note) => note.state !== 'refused'),
    };
  }

  /** After the commit: the stream, and the same effects as any other stage change. */
  private async publish(user: Caller, orgId: string, project: Project, { run, goal, moved, asked, others = [] }: Changed) {
    if (asked) await this.needs.tell(asked);
    // An agent did this, under the person's own token: that person must still be told.
    await this.goals.announce(user.id, orgId, project, moved, null);
    await withJobTitles(this.dataSource.manager, [run, ...others]);
    this.runEvents.emit(run, user.username);
    for (const other of others) {
      const owner = await this.dataSource.manager.findOneBy(User, { id: other.userId });
      this.runEvents.emit(other, owner?.username ?? 'Someone');
    }
    this.events.goal(project.id, goal.id);
  }
}
