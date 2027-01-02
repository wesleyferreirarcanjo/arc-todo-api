import { isDeepStrictEqual } from 'node:util';
import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager, IsNull } from 'typeorm';
import { formatTaskDisplayId } from '../common/utils/acronym.util';
import { appError } from '../errors/app-errors';
import { Project } from '../projects/project.entity';
import { ProjectAccessService } from '../projects/project-access.service';
import { PushService } from '../push/push.service';
import { ProjectQaProfile } from '../qa-info/project-qa-profile.entity';
import { withEnvironmentKind } from '../qa-info/qa-info.util';
import { TaskEvidence } from '../tasks/task-evidence.entity';
import { Task } from '../tasks/task.entity';
import { TaskStatus } from '../tasks/task.enums';
import { TasksService } from '../tasks/tasks.service';
import { goalAddress } from './goal-address.util';
import { GoalLine } from './goal-line.entity';
import { GoalNeed } from './goal-need.entity';
import { GoalNote } from './goal-note.entity';
import { ProjectSystem } from './project-system.entity';
import { GoalStage, statusOfStage } from './goal-stage.util';
import type { Goal, NeedKind } from './goal-view.util';
import { GoalsEventsService } from './goals-events.service';
import { GoalsService } from './goals.service';
import { assertOnGoals } from './on-goals';
import { ApproveBody, DecideBody, isTestUrl, parseAnswer, parseNeedBody } from './need.util';
import { waitsForDecision } from './waits-for-decision';
import { SystemRule } from './system-rule.entity';

type Answer = { optionId?: string; ok?: boolean; note?: string; evidenceId?: string; build?: string };

/** A goal whose old status may have changed, for the side effects after the commit. */
type Change = { goal: Task; previous: TaskStatus };

/** A need opened in a transaction, with what to tell after the commit. */
export type Asked = Change & { need: GoalNeed; created: boolean; notify: boolean };

/** What the plan page of a system shows. */
const discussGoals = (projectId: string, systemId: string) => ({
  projectId,
  systemId,
  goalStage: 'discuss' as const,
  parentTaskId: IsNull(),
  archivedInCycleId: IsNull(),
});

@Injectable()
export class NeedsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly access: ProjectAccessService,
    private readonly tasks: TasksService,
    private readonly push: PushService,
    private readonly goals: GoalsService,
    private readonly events: GoalsEventsService,
  ) {}

  /** Asking the same again returns the open need. A different approval takes the open one's place. */
  async open(goalId: string, kind: NeedKind, raw: unknown, agent: string): Promise<GoalNeed> {
    const parsed = parseNeedBody(kind, raw);
    if ('error' in parsed) throw appError('NEED_INVALID', parsed.error);
    const asked = await this.inGoal(goalId, async (manager, goal) => {
      assertOnGoals(await manager.findOneByOrFail(Project, { id: goal.projectId }));
      if (kind === 'approve') await this.assertTestUrl(manager, goal.projectId, (parsed.value as ApproveBody).url);
      return this.openIn(manager, goal, kind, parsed.value, agent);
    });
    if (asked.created) {
      await this.after(asked.goal.createdById, asked);
      await this.tell(asked);
    }
    return asked.need;
  }

  /**
   * The approval a finished goal needs: it has code a person has not accepted and a test page to see it on.
   * Null when there is nothing to look at. Runs in the caller's transaction; call `tell` after the commit.
   */
  async askApproval(manager: EntityManager, goal: Task, agent: string): Promise<Asked | null> {
    const [note] = await manager.query(
      `SELECT body->>'code' AS code FROM goal_notes WHERE task_id=$1 AND kind <> 'learned' AND body->>'code' <> ''
       ORDER BY created_at DESC LIMIT 1`,
      [goal.id],
    );
    const test = (await this.environments(manager, goal.projectId)).find((environment) => environment.kind === 'test');
    if (!note || !test) return null;
    const approvals = await manager.findBy(GoalNeed, { taskId: goal.id, kind: 'approve', state: 'answered' });
    if (approvals.some((need) => need.answer?.ok === true && need.body.build === note.code)) return null;
    const lines = await manager.find(GoalLine, { where: { taskId: goal.id }, order: { position: 'ASC' } });
    return this.openIn(manager, goal, 'approve', {
      ask: `Does "${goal.title}" look right?`,
      url: test.url,
      checked: lines.flatMap((line) => line.proof?.text ?? []),
      build: note.code,
    }, agent);
  }

  /** Code newer than an open approval: what it asked to look at is gone. True when one was withdrawn. */
  async dropStaleApproval(manager: EntityManager, goal: Task, build: string): Promise<boolean> {
    const open = await manager.findBy(GoalNeed, { taskId: goal.id, kind: 'approve', state: 'open' });
    const stale = open.filter((need) => need.body.build !== build);
    for (const need of stale) await manager.update(GoalNeed, need.id, { state: 'withdrawn' });
    if (stale.length) await this.moveTo(manager, goal, goal.goalStage, false);
    return stale.length > 0;
  }

  /** The stream and the phone. */
  async tell({ goal, need, notify }: Asked): Promise<void> {
    this.emit(goal, need.id, 'open');
    if (notify) await this.notify(goal, need.body as DecideBody | ApproveBody);
  }

  /** The person's answer: the need, the rule, the goal's stage and the note for the agent, together. */
  async answer(userId: string, needId: string, answer: Answer): Promise<void> {
    const change = await this.inNeed(userId, needId, (manager, need, goal) =>
      this.answerIn(manager, userId, need, goal, answer));
    await this.after(userId, change);
    this.emit(change.goal, needId, 'answered');
  }

  /** Every open question of the system's goals in Discuss gets its recommendation, all or none. */
  async answerAll(userId: string, projectId: string, systemId: string): Promise<string[]> {
    await this.assertSystem(userId, projectId, systemId);
    const answered = await this.dataSource.transaction(async (manager) => {
      // Locked in one order, so two of these cannot wait for each other.
      const goals = await manager.find(Task, {
        where: discussGoals(projectId, systemId),
        order: { id: 'ASC' },
        lock: { mode: 'pessimistic_write' },
      });
      const done: { goal: Task; needId: string }[] = [];
      for (const goal of goals) {
        const open = await manager.findBy(GoalNeed, { taskId: goal.id, kind: 'decide', state: 'open' });
        for (const need of open) {
          // A decide answer leaves the old status alone, so there is nothing to do after the commit.
          await this.answerIn(manager, userId, need, goal, { optionId: (need.body as DecideBody).recommended });
          done.push({ goal, needId: need.id });
        }
      }
      return done;
    });
    for (const { goal, needId } of answered) this.emit(goal, needId, 'answered');
    return answered.map((row) => row.needId);
  }

  /** The answers in words, readable by an AI that has no connection to Arc Todo. */
  async planText(userId: string, projectId: string, systemId: string): Promise<string> {
    const system = await this.assertSystem(userId, projectId, systemId);
    const manager = this.dataSource.manager;
    const { name, acronym } = await manager.findOneByOrFail(Project, { id: projectId });
    const goals = await manager.find(Task, {
      where: discussGoals(projectId, systemId),
      order: { taskNumber: 'ASC' },
    });
    const features = await manager.findBy(ProjectSystem, { parentId: systemId });
    // The shared part first, as on the page.
    const rank = (goal: Task) => {
      const feature = features.find((row) => row.id === goal.featureId);
      return feature ? (feature.shared ? 0 : 1) : 2;
    };
    const out = [`My plan for the system ${system.name}`, '', `Arc Todo project: ${name} (${acronym})`, `System id: ${system.id}`];
    for (const goal of goals.sort((a, b) => rank(a) - rank(b))) {
      const needs = (await manager.find(GoalNeed, {
        where: { taskId: goal.id, kind: 'decide' },
        order: { createdAt: 'ASC' },
      })).filter((need) => need.state !== 'withdrawn');
      const feature = features.find((row) => row.id === goal.featureId);
      const title = `${formatTaskDisplayId(acronym, goal.taskNumber)} ${goal.title}`;
      out.push('', feature && feature.name !== goal.title ? `${feature.name}: ${title}` : title);
      if (!needs.length) out.push('- No questions yet');
      for (const need of needs) {
        const body = need.body as DecideBody;
        const chosen = body.options.find((option) => option.id === need.answer?.optionId);
        out.push(`- ${body.question}`);
        if (need.state !== 'answered' || !chosen) {
          out.push(`  Not decided yet (options: ${body.options.map((option) => option.label).join(' | ')})`);
          continue;
        }
        out.push(
          `  I chose: ${chosen.label}${chosen.id === body.recommended ? ' (recommended)' : ''}`,
          `  It means: Good: ${chosen.good}. Bad: ${chosen.bad}`,
          `  Not chosen: ${body.options.filter((option) => option !== chosen).map((option) => option.label).join(' | ')}`,
        );
      }
    }
    const rules = await manager.find(SystemRule, {
      where: { projectId, systemId, active: true },
      order: { createdAt: 'ASC' },
    });
    if (rules.length) out.push('', `Rules of ${system.name}:`, ...rules.map((rule) => `- ${rule.text}`));
    out.push('', `/arc-todo-goals plan the features of ${system.name} in Arc Todo project ${acronym}. ` +
      `Keep going until every feature has a finish line, steps and what it waits for. Use these answers and rules and do not ask them again.`);
    return out.join('\n');
  }

  private async answerIn(
    manager: EntityManager,
    userId: string,
    need: GoalNeed,
    goal: Task,
    answer: Answer,
  ): Promise<Change> {
    if (need.state !== 'open') await this.refuseClosed(manager, need);
    const { build, ...given } = answer;
    // "Looks right" counts only for the build the person saw.
    if (need.kind === 'approve' && need.body.build) {
      if (!build) throw appError('NEED_INVALID', 'Say which build you looked at.');
      if (build !== need.body.build) throw this.newBuild(need);
    }
    const parsed = parseAnswer(need.kind, need.body, given);
    if ('error' in parsed) throw appError('NEED_INVALID', parsed.error);
    const value = parsed.value;
    const previous = goal.status;
    const stored: Record<string, unknown> = { ...value };
    let said = 'Looks right';

    if ('optionId' in value) {
      const body = need.body as DecideBody;
      const label = body.options.find((option) => option.id === value.optionId)!.label;
      said = `${body.question} Answer: ${label}`;
      await manager.save(manager.create(SystemRule, {
        projectId: goal.projectId,
        systemId: goal.systemId,
        text: body.rule.split('{answer}').join(label),
        needId: need.id,
      }));
    } else if (value.ok) {
      const lines = await manager.findBy(GoalLine, { taskId: goal.id });
      // A learned note nobody checked keeps the goal open for its second check.
      const [unchecked] = await manager.query(
        `SELECT 1 FROM goal_notes WHERE task_id=$1 AND kind='learned' AND body->>'state'='unchecked' LIMIT 1`,
        [goal.id],
      );
      if (!unchecked && lines.every((line) => line.done)) await this.moveTo(manager, goal, 'done', false);
      else await this.moveTo(manager, goal, 'running', false);
    } else {
      said = `Not yet: ${value.note}`;
      if (value.evidenceId) await this.assertEvidence(manager, goal.id, value.evidenceId);
      const last = await manager.findOne(GoalLine, { where: { taskId: goal.id }, order: { position: 'DESC' } });
      const line = await manager.save(
        manager.create(GoalLine, { taskId: goal.id, position: (last?.position ?? -1) + 1, text: said }),
      );
      stored.lineId = line.id;
      const jobs = await manager.find(Task, {
        where: { parentTaskId: goal.id },
        order: { createdAt: 'ASC', taskNumber: 'ASC' },
      });
      const job = jobs[jobs.length - 1];
      if (job) {
        stored.jobId = job.id;
        await this.setJob(manager, job.id, 'ready');
      }
      await this.moveTo(manager, goal, 'running', false);
    }

    await manager.save(manager.create(GoalNote, {
      taskId: goal.id,
      kind: 'reply',
      body: {
        needId: need.id,
        text: said,
        ...('evidenceId' in value && { evidenceId: value.evidenceId }),
      },
    }));
    Object.assign(need, { state: 'answered', answer: stored, answeredById: userId, answeredAt: new Date() });
    await manager.save(need);
    await this.backToReady(manager, goal, need);
    return { goal, previous };
  }

  /** Takes the answer back, as long as no agent has read it. */
  async undo(userId: string, needId: string): Promise<void> {
    const change = await this.inNeed(userId, needId, async (manager, need, goal) => {
      if (need.state !== 'answered') throw appError('NEED_CLOSED', 'There is no answer to undo.');
      const [{ read_at: readAt }] = await manager.query('SELECT read_at FROM goal_needs WHERE id=$1', [need.id]);
      if (readAt) throw appError('NEED_READ');
      const previous = goal.status;
      const answer = need.answer as Answer & { lineId?: string; jobId?: string };

      if (need.kind === 'decide') {
        await manager.delete(SystemRule, { needId: need.id });
        if (goal.goalStage === 'ready') await this.moveTo(manager, goal, 'discuss', false);
      } else {
        const [newer] = await manager.findBy(GoalNeed, { taskId: goal.id, kind: 'approve', state: 'open' });
        if (newer) throw this.newBuild(newer);
        if (answer.lineId) await manager.delete(GoalLine, { id: answer.lineId, taskId: goal.id });
        if (answer.jobId) await this.setJob(manager, answer.jobId, 'done');
        await this.moveTo(manager, goal, 'running', true);
      }
      await manager.query(`DELETE FROM goal_notes WHERE task_id=$1 AND body->>'needId'=$2`, [goal.id, need.id]);
      await manager.update(GoalNeed, need.id, {
        state: 'open',
        answer: null,
        answeredById: null,
        answeredAt: null,
      });
      return { goal, previous };
    });
    await this.after(userId, change);
    this.emit(change.goal, needId, 'open');
  }

  /** The agent's question no longer needs an answer. */
  async withdraw(needId: string, agent: string): Promise<void> {
    const found = await this.dataSource.getRepository(GoalNeed).findOneBy({ id: needId });
    if (!found) throw appError('GOAL_NOT_FOUND');
    const change = await this.inGoal(found.taskId, async (manager, goal) => {
      const need = await manager.findOneByOrFail(GoalNeed, { id: needId });
      if (need.state !== 'open') await this.refuseClosed(manager, need);
      const previous = goal.status;
      await manager.update(GoalNeed, need.id, { state: 'withdrawn' });
      await manager.save(manager.create(GoalNote, {
        taskId: goal.id,
        kind: 'step',
        agent,
        body: { needId, text: 'Withdrew a question' },
      }));
      if (need.kind === 'approve') await this.moveTo(manager, goal, goal.goalStage, false);
      else await this.backToReady(manager, goal, need);
      return { goal, previous };
    });
    await this.after(change.goal.createdById, change);
    this.emit(change.goal, needId, 'withdrawn');
  }

  /** An agent read this goal: the answers it saw can no longer be undone. */
  async markRead(goal: Pick<Goal, 'id' | 'rules'>, manager = this.dataSource.manager): Promise<void> {
    await manager.query(
      `UPDATE goal_needs SET read_at=now() WHERE state='answered' AND read_at IS NULL AND (task_id=$1 OR id=ANY($2::uuid[]))`,
      [goal.id, goal.rules.flatMap((rule) => rule.needId ?? [])],
    );
  }

  async listRules(userId: string, projectId: string): Promise<SystemRule[]> {
    await this.access.assertProjectAccess(userId, projectId);
    return this.dataSource.getRepository(SystemRule).find({ where: { projectId }, order: { createdAt: 'ASC' } });
  }

  async updateRule(
    userId: string,
    projectId: string,
    ruleId: string,
    changes: { text?: string; active?: boolean },
  ): Promise<SystemRule> {
    await this.access.assertProjectAccess(userId, projectId);
    const repository = this.dataSource.getRepository(SystemRule);
    const rule = await repository.findOneBy({ id: ruleId, projectId });
    if (!rule) throw appError('GOAL_NOT_FOUND', 'We couldn’t find that rule.');
    if (changes.text !== undefined) rule.text = changes.text;
    if (changes.active !== undefined) rule.active = changes.active;
    return repository.save(rule);
  }

  /** The need belongs to this goal of this project, and the person can read the project. */
  async assertNeed(userId: string, projectId: string, goalId: string, needId: string): Promise<void> {
    await this.assertGoal(userId, projectId, goalId);
    if (!(await this.dataSource.getRepository(GoalNeed).existsBy({ id: needId, taskId: goalId }))) {
      throw appError('GOAL_NOT_FOUND');
    }
  }

  async assertGoal(userId: string, projectId: string, goalId: string): Promise<void> {
    await this.access.assertProjectAccess(userId, projectId);
    const where = { id: goalId, projectId, parentTaskId: IsNull() };
    if (!(await this.dataSource.getRepository(Task).existsBy(where))) throw appError('GOAL_NOT_FOUND');
  }

  private async inNeed<T>(
    userId: string,
    needId: string,
    run: (manager: EntityManager, need: GoalNeed, goal: Task) => Promise<T>,
  ): Promise<T> {
    const found = await this.dataSource.getRepository(GoalNeed).findOneBy({ id: needId });
    const task = found && (await this.dataSource.getRepository(Task).findOneBy({ id: found.taskId }));
    if (!task) throw appError('GOAL_NOT_FOUND');
    await this.access.assertProjectAccess(userId, task.projectId);
    return this.inGoal(task.id, async (manager, goal) =>
      run(manager, await manager.findOneByOrFail(GoalNeed, { id: needId }), goal),
    );
  }

  /** One writer per project, as takes and reports, so the second of two answers sees the first. */
  private inGoal<T>(goalId: string, work: (manager: EntityManager, goal: Task) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(async (manager) => {
      await manager.query(
        'SELECT id FROM projects WHERE id=(SELECT project_id FROM tasks WHERE id=$1) FOR NO KEY UPDATE',
        [goalId],
      );
      const goal = await manager.findOneBy(Task, { id: goalId, parentTaskId: IsNull() });
      if (!goal) throw appError('GOAL_NOT_FOUND');
      return work(manager, goal);
    });
  }

  private async openIn(
    manager: EntityManager,
    goal: Task,
    kind: NeedKind,
    body: DecideBody | ApproveBody,
    agent: string,
  ): Promise<Asked> {
    const previous = goal.status;
    const open = await manager.findBy(GoalNeed, { taskId: goal.id, kind, state: 'open' });
    const same = open.find((need) =>
      kind === 'decide' ? need.body.question === (body as DecideBody).question : isDeepStrictEqual(need.body, body),
    );
    if (same) return { need: same, goal, previous, created: false, notify: false };

    const notify = !!goal.createdById && !(await this.hasOpenNeed(manager, goal.projectId, goal.createdById));
    // One approval at a time, under the same id: a page that shows the old build is refused by its build.
    const replaced = kind === 'approve' ? open[0] : undefined;
    // A goal that waits for a decision is not Ready. It goes back there with the last answer.
    const wasReady = kind === 'decide' && (goal.goalStage === 'ready' || open.some((other) => other.body.wasReady));
    const need = await manager.save(
      manager.create(GoalNeed, {
        ...replaced, taskId: goal.id, kind, body: { ...body, ...(wasReady && { wasReady }) }, askedBy: agent,
      }),
    );
    if (kind === 'approve') await this.moveTo(manager, goal, 'running', true);
    else if (goal.goalStage === 'ready') await this.moveTo(manager, goal, 'discuss', false);
    return { need, goal, previous, created: true, notify };
  }

  /** The last answer brings a goal back to Ready when the question took it from there. */
  private async backToReady(manager: EntityManager, goal: Task, need: GoalNeed) {
    if (!need.body.wasReady || goal.goalStage !== 'discuss') return;
    if (await waitsForDecision(manager, goal.id)) return;
    await this.moveTo(manager, goal, 'ready', false);
  }

  private async setJob(manager: EntityManager, jobId: string, stage: 'ready' | 'done') {
    await manager.query(
      `UPDATE tasks SET goal_stage=$2, status=$3, job_step_at=NULL, held_by_run_id=NULL, held_until=NULL WHERE id=$1`,
      [jobId, stage, statusOfStage(stage, false)],
    );
  }

  private emit(goal: Task, needId: string, state: GoalNeed['state']) {
    this.events.goal(goal.projectId, goal.id);
    this.events.need(goal.projectId, { goalId: goal.id, needId, state });
  }

  private async assertSystem(userId: string, projectId: string, systemId: string): Promise<ProjectSystem> {
    await this.access.assertProjectAccess(userId, projectId);
    const system = await this.dataSource.getRepository(ProjectSystem)
      .findOneBy({ id: systemId, projectId, parentId: IsNull() });
    if (!system) throw appError('GOAL_SYSTEM_OTHER_PROJECT');
    return system;
  }

  private newBuild(need: GoalNeed) {
    return appError('NEED_NEW_BUILD', undefined, { needId: need.id, build: need.body.build });
  }

  private async refuseClosed(manager: EntityManager, need: GoalNeed): Promise<never> {
    if (need.state === 'answered') throw appError('NEED_CLOSED');
    if (need.kind === 'approve') {
      const newer = await manager.findOneBy(GoalNeed, { taskId: need.taskId, kind: 'approve', state: 'open' });
      if (newer) throw this.newBuild(newer);
    }
    throw appError('NEED_CLOSED', 'This question was withdrawn.');
  }

  /** A stage change derives the old status, as GoalsService does. */
  private async moveTo(manager: EntityManager, goal: Task, stage: GoalStage, openApprove: boolean) {
    const status = statusOfStage(stage, openApprove);
    goal.goalStage = stage;
    if (status === TaskStatus.DONE && goal.status !== status) {
      await this.tasks.guardManualDone(manager, goal.projectId, goal.id);
      await this.tasks.completeAllSubtasks(goal.id, manager.getRepository(Task));
    }
    goal.status = status;
    await manager.save(goal);
  }

  private async environments(manager: EntityManager, projectId: string) {
    const profile = await manager.findOneBy(ProjectQaProfile, { projectId });
    return withEnvironmentKind(profile?.environments ?? []);
  }

  private async assertTestUrl(manager: EntityManager, projectId: string, url: string) {
    if (!isTestUrl(url, await this.environments(manager, projectId))) {
      throw appError('NEED_INVALID', '"url" must be a page of a test environment in the project’s QA info.');
    }
  }

  private async assertEvidence(manager: EntityManager, goalId: string, evidenceId: string) {
    const [row] = await manager.query(
      `SELECT 1 FROM ${manager.getRepository(TaskEvidence).metadata.tableName} e
       JOIN tasks t ON t.id=e.task_id WHERE e.id::text=$1 AND (t.id=$2 OR t.parent_task_id=$2)`,
      [evidenceId, goalId],
    );
    if (!row) throw appError('NEED_INVALID', 'That picture does not belong to this goal.');
  }

  private async hasOpenNeed(manager: EntityManager, projectId: string, personId: string): Promise<boolean> {
    const rows = await manager.query(
      `SELECT 1 FROM goal_needs n JOIN tasks t ON t.id=n.task_id
       WHERE n.state='open' AND t.project_id=$1 AND t.created_by_id=$2 LIMIT 1`,
      [projectId, personId],
    );
    return rows.length > 0;
  }

  private async notify(goal: Task, body: DecideBody | ApproveBody) {
    const project = await this.dataSource.getRepository(Project).findOneByOrFail({ id: goal.projectId });
    const displayId = formatTaskDisplayId(project.acronym, goal.taskNumber);
    // No actor: the agent asks under the person's own token, and that person must still be told.
    await this.push.notifyUser(goal.createdById, null, 'needs_you', {
      kind: 'needs_you',
      title: project.name,
      body: 'question' in body ? body.question : body.ask,
      // A question is answered on Goals, whichever board its project uses.
      url: goalAddress(displayId),
      taskId: goal.id,
      displayId,
    });
  }

  private async after(userId: string | null, { goal, previous }: Change) {
    const actor = userId ?? goal.createdById;
    if (goal.status === previous || !actor) return;
    const project = await this.dataSource.getRepository(Project).findOneByOrFail({ id: goal.projectId });
    await this.goals.announce(actor, project.organizationId, project, [{ task: goal, previous }]);
  }
}
