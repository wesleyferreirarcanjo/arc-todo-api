import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import { Brackets, DataSource, In, MoreThanOrEqual, Repository, IsNull } from 'typeorm';
import { parseTaskDisplayId } from '../common/utils/acronym.util';
import { ProjectDesign } from '../design/project-design.entity';
import { ProjectDesignPage } from '../design/project-design-page.entity';
import { appError } from '../errors/app-errors';
import { applyStop, heldGoal, renewHolds, renewRunHolds, withJobTitles } from '../goals/goal-hold';
import { GoalsEventsService } from '../goals/goals-events.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { Project } from '../projects/project.entity';
import { ProjectsService } from '../projects/projects.service';
import { Task } from '../tasks/task.entity';
import { User } from '../users/user.entity';
import { AgentRun } from './agent-run.entity';
import { AgentRunsEventsService } from './agent-runs-events.service';
import {
  AGENT_RUN_ACTIVE_MS,
  AGENT_RUN_RECENT_MS,
  applyHeartbeat,
  hashSignalKey,
  isActiveRun,
  messageText,
  takeUndelivered,
  toRunOut,
  type AgentRunMessageKind,
  type AgentRunOut,
  type AgentSignalKind,
} from './agent-runs.util';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type HeartbeatInput = {
  mcp_session_id: string;
  agent_name: string;
  tool: string;
  project?: string;
  task_id?: string;
  page_id?: string;
};

export type HeartbeatResult = {
  run_id: string | null;
  messages: Array<{ kind: AgentRunMessageKind; text: string }>;
};

type Refs = { projectId: string; taskId: string | null; designPageId: string | null };

@Injectable()
export class AgentRunsService {
  private readonly logger = new Logger(AgentRunsService.name);

  constructor(
    @InjectRepository(AgentRun)
    private readonly runs: Repository<AgentRun>,
    @InjectRepository(Task)
    private readonly tasks: Repository<Task>,
    @InjectRepository(Project)
    private readonly projects: Repository<Project>,
    @InjectRepository(ProjectDesignPage)
    private readonly pages: Repository<ProjectDesignPage>,
    @InjectRepository(ProjectDesign)
    private readonly designs: Repository<ProjectDesign>,
    @InjectRepository(User)
    private readonly users: Repository<User>,
    private readonly projectAccess: ProjectAccessService,
    private readonly projectsService: ProjectsService,
    private readonly dataSource: DataSource,
    private readonly events: AgentRunsEventsService,
    private readonly goalEvents?: GoalsEventsService,
  ) {}

  /** Records an MCP call and hands back undelivered Stop/Redirect (BR-AGENT-01, BR-AGENT-03). */
  async heartbeat(userId: string, input: HeartbeatInput): Promise<HeartbeatResult> {
    const refs = await this.resolveRefs(userId, input);
    if (!refs) return { run_id: null, messages: [] };

    const now = new Date();
    const { run, delivered, stoppedGoal } = await this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(AgentRun);
      const rows = await repo.find({
        where: {
          userId,
          mcpSessionId: input.mcp_session_id,
          projectId: refs.projectId,
        },
        lock: { mode: 'pessimistic_write' },
      });
      // Helpers report with their run_id. A call without one is the session itself, or the
      // only live helper; it never adds an unlabelled run beside live labelled ones.
      const own = rows.find((row) => !row.label && row.agentName === input.agent_name);
      const helpers = rows.filter((row) => row.label && isActiveRun(row, now));
      const target = !helpers.length || own?.jobId ? (own ?? null) : helpers.length === 1 ? helpers[0] : null;
      if (refs.taskId) await renewHolds(manager, rows.map((row) => row.id), refs.taskId);
      if (!target && helpers.length) return { run: null, delivered: [], stoppedGoal: null };

      const next = applyHeartbeat(
        target,
        { id: target?.id ?? randomUUID(), userId, projectId: refs.projectId },
        {
          mcpSessionId: input.mcp_session_id,
          agentName: input.agent_name,
          tool: input.tool,
          // A run that holds a job stays on its goal, whatever else the agent reads.
          taskId: target?.jobId ? null : refs.taskId,
          designPageId: refs.designPageId,
        },
        now,
      );
      const alone = rows.every((row) => row.id === target?.id || !isActiveRun(row, now));
      const taken = alone ? takeUndelivered(next.messages, now) : { messages: next.messages, delivered: [] };
      // ponytail: two first-ever heartbeats of one session racing can hit the
      // unique key; the loser's call fails and the next heartbeat upserts.
      const draft = repo.create({ ...(next as AgentRun), messages: taken.messages });
      let stoppedGoal: string | null = null;
      if (taken.delivered.some((m) => m.kind === 'stop') && target) {
        stoppedGoal = await heldGoal(manager, draft.id);
        if (stoppedGoal) await applyStop(manager, draft, stoppedGoal, draft.label ? `${draft.agentName} (${draft.label})` : draft.agentName, false);
      }
      return { run: await repo.save(draft), delivered: taken.delivered, stoppedGoal };
    });

    if (!run) return { run_id: null, messages: [] };
    await this.publish(run);
    if (stoppedGoal) this.goalEvents?.goal(refs.projectId, stoppedGoal);
    return {
      run_id: run.id,
      messages: delivered.map((m) => ({ kind: m.kind, text: messageText(m) })),
    };
  }

  async listActive(
    userId: string,
    orgId: string,
    projectId: string,
  ): Promise<{ runs: AgentRunOut[] }> {
    await this.projectsService.findOne(userId, orgId, projectId);
    const now = new Date();
    const rows = await this.runs.find({
      where: {
        projectId,
        endedAt: IsNull(),
        lastSeenAt: MoreThanOrEqual(new Date(now.getTime() - AGENT_RUN_ACTIVE_MS)),
      },
      relations: { user: true },
      order: { lastSeenAt: 'DESC' },
    });
    await withJobTitles(this.runs.manager, rows);
    return {
      runs: rows
        .filter((run) => isActiveRun(run, now))
        .map((run) => toRunOut(run, run.user?.username ?? 'Someone', userId)),
    };
  }

  /**
   * Agents seen lately in every project the person can read, on a goal or not (BR-AGENT-05),
   * and, however old or ended, the ones that still hold an unfinished job.
   */
  async listRecent(userId: string): Promise<{ runs: AgentRunOut[] }> {
    const projects = await this.projectAccess.listAccessibleProjects(userId);
    if (!projects.length) return { runs: [] };
    const rows = await this.runs
      .createQueryBuilder('run')
      .leftJoinAndSelect('run.user', 'user')
      .where({ projectId: In(projects.map((project) => project.id)) })
      .andWhere(
        new Brackets((any) =>
          any
            .where({ endedAt: IsNull(), lastSeenAt: MoreThanOrEqual(new Date(Date.now() - AGENT_RUN_RECENT_MS)) })
            .orWhere(
              `EXISTS (SELECT 1 FROM tasks job
                WHERE job.id = run.job_id AND job.held_by_run_id = run.id AND job.goal_stage <> 'done')`,
            ),
        ),
      )
      .orderBy('run.lastSeenAt', 'DESC')
      .getMany();
    await withJobTitles(this.runs.manager, rows);
    return { runs: rows.map((run) => toRunOut(run, run.user?.username ?? 'Someone', userId)) };
  }

  async assertMember(userId: string, orgId: string, projectId: string): Promise<void> {
    await this.projectsService.findOne(userId, orgId, projectId);
  }

  /** Only the account the agent runs as may Stop or Redirect it (BR-AGENT-02). */
  async addMessage(
    userId: string,
    orgId: string,
    projectId: string,
    runId: string,
    kind: AgentRunMessageKind,
    text: string | undefined,
  ): Promise<{ id: string }> {
    await this.projectsService.findOne(userId, orgId, projectId);
    const trimmed = (text ?? '').trim();
    if (kind === 'redirect' && !trimmed) throw appError('AGENT_REDIRECT_TEXT_REQUIRED');

    const id = randomUUID();
    const run = await this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(AgentRun);
      const found = await repo.findOne({
        where: { id: runId, projectId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!found) throw appError('AGENT_RUN_NOT_FOUND');
      if (found.userId !== userId) throw appError('AGENT_RUN_OWNER_ONLY');
      found.messages = [
        ...found.messages,
        {
          id,
          kind,
          text: kind === 'redirect' ? trimmed : '',
          created_at: new Date().toISOString(),
          delivered_at: null,
        },
      ];
      return repo.save(found);
    });
    await this.publish(run);
    return { id };
  }

  /**
   * A sign from the agent's computer, without a login: the key names the one run it may touch.
   * Signs can arrive out of order, so only a higher `seq` counts.
   */
  async signal(key: string, kind: AgentSignalKind, seq: number): Promise<void> {
    const hash = hashSignalKey(key);
    const run = await this.dataSource.transaction(async (manager) => {
      // One conditional write, so two signs at once cannot both pass the seq check.
      const [rows] = await manager.query(
        `UPDATE agent_runs SET signal_seq = $2,
           end_kind = $3::text,
           ended_at = CASE WHEN $3::text IS NULL THEN NULL ELSE now() END,
           last_seen_at = CASE WHEN $3::text IS NULL THEN now() ELSE last_seen_at END,
           signal_at = CASE WHEN $3::text IS NULL THEN now() ELSE signal_at END
         WHERE signal_hash = $1 AND (signal_seq IS NULL OR signal_seq < $2)
         RETURNING id`,
        [hash, seq, kind === 'working' ? null : kind],
      );
      if (!rows.length) {
        if (await manager.existsBy(AgentRun, { signalHash: hash })) return null;
        throw appError('AGENT_RUN_NOT_FOUND');
      }
      if (kind === 'working') await renewRunHolds(manager, rows[0].id);
      return manager.findOneByOrFail(AgentRun, { id: rows[0].id });
    });
    if (run) await this.publish(run);
  }

  private async publish(run: AgentRun): Promise<void> {
    await withJobTitles(this.dataSource.manager, [run]);
    const owner = await this.users.findOne({
      where: { id: run.userId },
      select: { id: true, username: true },
    });
    this.events.emit(run, owner?.username ?? 'Someone');
  }

  /** Task, then page, then project; null for org-level calls or refs the caller cannot see. */
  private async resolveRefs(userId: string, input: HeartbeatInput): Promise<Refs | null> {
    try {
      let refs: Refs | null = null;
      if (input.task_id) {
        const task = await this.findTask(input.task_id);
        if (task) refs = { projectId: task.projectId, taskId: task.id, designPageId: null };
      }
      if (input.page_id && UUID_RE.test(input.page_id)) {
        const page = await this.pages.findOne({ where: { id: input.page_id } });
        const design = page
          ? await this.designs.findOne({ where: { id: page.designId } })
          : null;
        if (design && (!refs || refs.projectId === design.projectId)) {
          refs = { projectId: design.projectId, taskId: refs?.taskId ?? null, designPageId: page!.id };
        }
      }
      if (!refs && input.project) {
        const project = UUID_RE.test(input.project)
          ? await this.projects.findOne({ where: { id: input.project } })
          : await this.projectsService.findByAcronym(input.project);
        if (project) refs = { projectId: project.id, taskId: null, designPageId: null };
      }
      if (!refs) return null;
      await this.projectAccess.assertProjectAccess(userId, refs.projectId);
      return refs;
    } catch (error) {
      this.logger.debug(`agent heartbeat refs not resolved: ${(error as Error).message}`);
      return null;
    }
  }

  private async findTask(identifier: string): Promise<Task | null> {
    if (UUID_RE.test(identifier)) {
      return this.tasks.findOne({ where: { id: identifier } });
    }
    const parsed = parseTaskDisplayId(identifier);
    if (!parsed) return null;
    const project = await this.projectsService.findByAcronym(parsed.acronym);
    if (!project) return null;
    return this.tasks.findOne({
      where: { projectId: project.id, taskNumber: parsed.taskNumber },
    });
  }
}
