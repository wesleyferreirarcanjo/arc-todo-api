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
import { QaQueueService } from '../qa-queue/qa-queue.service';
import { statusLeftQaTest } from '../qa-queue/qa-queue.util';
import { TaskEvidence } from '../tasks/task-evidence.entity';
import { Task } from '../tasks/task.entity';
import { TaskStatus } from '../tasks/task.enums';
import { TasksService } from '../tasks/tasks.service';
import { UserActivityAction } from '../user-activity/user-activity-action.enum';
import { UserActivityService } from '../user-activity/user-activity.service';
import { GoalLine } from './goal-line.entity';
import { GoalNeed } from './goal-need.entity';
import { GoalNote } from './goal-note.entity';
import { ProjectSystem } from './project-system.entity';
import { GoalStage, statusOfStage } from './goal-stage.util';
import type { Goal, NeedKind } from './goal-view.util';
import { ApproveBody, DecideBody, isTestUrl, parseAnswer, parseNeedBody } from './need.util';
import { SystemRule } from './system-rule.entity';

type Answer = { optionId?: string; ok?: boolean; note?: string; evidenceId?: string };

/** A goal whose old status may have changed, for the side effects after the commit. */
type Change = { goal: Task; previous: TaskStatus };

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
    private readonly qaQueue: QaQueueService,
    private readonly activity: UserActivityService,
  ) {}

  /** Asking the same again returns the open need. A different approval replaces the open one. */
  async open(goalId: string, kind: NeedKind, raw: unknown, agent: string): Promise<GoalNeed> {
    const parsed = parseNeedBody(kind, raw);
    if ('error' in parsed) throw appError('NEED_INVALID', parsed.error);
    const body = parsed.value;

    const result = await this.dataSource.transaction(async (manager) => {
      const goal = await this.lockGoal(manager, goalId);
      if (kind === 'approve') await this.assertTestUrl(manager, goal.projectId, (body as ApproveBody).url);
      const open = await manager.findBy(GoalNeed, { taskId: goalId, kind, state: 'open' });
      const same = open.find((need) =>
        kind === 'decide'
          ? need.body.question === (body as DecideBody).question
          : isDeepStrictEqual(need.body, body),
      );
      if (same) return { need: same };

      const first = !!goal.createdById && !(await this.hasOpenNeed(manager, goal.projectId, goal.createdById));
      // The old build is not the one to look at any more.
      if (kind === 'approve') await manager.update(GoalNeed, { taskId: goalId, kind, state: 'open' }, { state: 'withdrawn' });
      const need = await manager.save(
        manager.create(GoalNeed, { taskId: goalId, kind, body: { ...body }, askedBy: agent }),
      );
      const previous = goal.status;
      if (kind === 'approve') await this.moveTo(manager, goal, 'running', true);
      return { need, change: { goal, previous }, notify: first };
    });

    if (result.change) await this.after(result.change.goal.createdById, result.change);
    if (result.notify) await this.notify(result.change!.goal, body);
    return result.need;
  }

  /** The person's answer: the need, the rule, the goal's stage and the note for the agent, together. */
  async answer(userId: string, needId: string, answer: Answer): Promise<void> {
    const change = await this.inNeed(userId, needId, (manager, need, goal) =>
      this.answerIn(manager, userId, need, goal, answer));
    await this.after(userId, change);
  }

  /** Every open question of the system's goals in Discuss gets its recommendation, all or none. */
  async answerAll(userId: string, projectId: string, systemId: string): Promise<string[]> {
    await this.assertSystem(userId, projectId, systemId);
    return this.dataSource.transaction(async (manager) => {
      // Locked in one order, so two of these cannot wait for each other.
      const goals = await manager.find(Task, {
        where: discussGoals(projectId, systemId),
        order: { id: 'ASC' },
        lock: { mode: 'pessimistic_write' },
      });
      const needIds: string[] = [];
      for (const goal of goals) {
        const open = await manager.findBy(GoalNeed, { taskId: goal.id, kind: 'decide', state: 'open' });
        for (const need of open) {
          // A decide answer leaves the old status alone, so there is nothing to do after the commit.
          await this.answerIn(manager, userId, need, goal, { optionId: (need.body as DecideBody).recommended });
          needIds.push(need.id);
        }
      }
      return needIds;
    });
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
    const out = [`My plan for ${system.name} (${name}).`];
    for (const goal of goals.sort((a, b) => rank(a) - rank(b))) {
      const needs = (await manager.find(GoalNeed, {
        where: { taskId: goal.id, kind: 'decide' },
        order: { createdAt: 'ASC' },
      })).filter((need) => need.state !== 'withdrawn');
      const feature = features.find((row) => row.id === goal.featureId);
      const title = `${formatTaskDisplayId(acronym, goal.taskNumber).slice(1)} ${goal.title}`;
      out.push('', feature && feature.name !== goal.title ? `${feature.name}: ${title}` : title);
      if (!needs.length) out.push('- No questions yet');
      for (const need of needs) {
        const body = need.body as DecideBody;
        const chosen = body.options.find((option) => option.id === need.answer?.optionId);
        out.push(`- ${body.question} ${need.state === 'answered' && chosen ? chosen.label : 'Not decided yet'}`);
      }
    }
    const rules = await manager.find(SystemRule, {
      where: { projectId, systemId, active: true },
      order: { createdAt: 'ASC' },
    });
    if (rules.length) out.push('', `Rules of ${system.name}:`, ...rules.map((rule) => `- ${rule.text}`));
    out.push('', `/goal Every feature of ${system.name} has a finish line, jobs and what it waits for. ` +
      'Use these answers and rules and do not ask them again.');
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
    const parsed = parseAnswer(need.kind, need.body, answer);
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
      if (lines.every((line) => line.done)) await this.moveTo(manager, goal, 'done', false);
      else await this.moveTo(manager, goal, 'running', false);
    } else {
      said = `Not yet: ${value.note}`;
      if (value.evidenceId) await this.assertEvidence(manager, goal.id, value.evidenceId);
      const last = await manager.findOne(GoalLine, { where: { taskId: goal.id }, order: { position: 'DESC' } });
      const line = await manager.save(
        manager.create(GoalLine, { taskId: goal.id, position: (last?.position ?? -1) + 1, text: said }),
      );
      stored.lineId = line.id;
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
    return { goal, previous };
  }

  /** Takes the answer back, as long as no agent has read it. */
  async undo(userId: string, needId: string): Promise<void> {
    const change = await this.inNeed(userId, needId, async (manager, need, goal) => {
      if (need.state !== 'answered') throw appError('NEED_CLOSED', 'There is no answer to undo.');
      const [{ read_at: readAt }] = await manager.query('SELECT read_at FROM goal_needs WHERE id=$1', [need.id]);
      if (readAt) throw appError('NEED_READ');
      const previous = goal.status;
      const answer = need.answer as Answer & { lineId?: string };

      if (need.kind === 'decide') {
        await manager.delete(SystemRule, { needId: need.id });
      } else {
        const [newer] = await manager.findBy(GoalNeed, { taskId: goal.id, kind: 'approve', state: 'open' });
        if (newer) throw this.newBuild(newer);
        if (answer.lineId) await manager.delete(GoalLine, { id: answer.lineId, taskId: goal.id });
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
  }

  /** The agent's question no longer needs an answer. */
  async withdraw(needId: string, agent: string): Promise<void> {
    const found = await this.dataSource.getRepository(GoalNeed).findOneBy({ id: needId });
    if (!found) throw appError('NEED_NOT_FOUND');
    const change = await this.dataSource.transaction(async (manager) => {
      const goal = await this.lockGoal(manager, found.taskId);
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
      return { goal, previous };
    });
    await this.after(found.answeredById, change);
  }

  /** An agent read this goal: the answers it saw can no longer be undone. */
  async markRead(goal: Pick<Goal, 'id' | 'rules'>): Promise<void> {
    await this.dataSource.query(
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
    if (!rule) throw appError('NEED_NOT_FOUND', 'We couldn’t find that rule.');
    if (changes.text !== undefined) rule.text = changes.text;
    if (changes.active !== undefined) rule.active = changes.active;
    return repository.save(rule);
  }

  /** The need belongs to this goal of this project, and the person can read the project. */
  async assertNeed(userId: string, projectId: string, goalId: string, needId: string): Promise<void> {
    await this.assertGoal(userId, projectId, goalId);
    if (!(await this.dataSource.getRepository(GoalNeed).existsBy({ id: needId, taskId: goalId }))) {
      throw appError('NEED_NOT_FOUND');
    }
  }

  async assertGoal(userId: string, projectId: string, goalId: string): Promise<void> {
    await this.access.assertProjectAccess(userId, projectId);
    const where = { id: goalId, projectId, parentTaskId: IsNull() };
    if (!(await this.dataSource.getRepository(Task).existsBy(where))) throw appError('GOAL_NOT_FOUND');
  }

  /** One writer per goal, so the second of two answers sees the first. */
  private async inNeed<T>(
    userId: string,
    needId: string,
    run: (manager: EntityManager, need: GoalNeed, goal: Task) => Promise<T>,
  ): Promise<T> {
    const found = await this.dataSource.getRepository(GoalNeed).findOneBy({ id: needId });
    const task = found && (await this.dataSource.getRepository(Task).findOneBy({ id: found.taskId }));
    if (!task) throw appError('NEED_NOT_FOUND');
    await this.access.assertProjectAccess(userId, task.projectId);
    return this.dataSource.transaction(async (manager) => {
      const goal = await this.lockGoal(manager, task.id);
      return run(manager, await manager.findOneByOrFail(GoalNeed, { id: needId }), goal);
    });
  }

  private async lockGoal(manager: EntityManager, goalId: string): Promise<Task> {
    const goal = await manager.findOne(Task, {
      where: { id: goalId, parentTaskId: IsNull() },
      lock: { mode: 'pessimistic_write' },
    });
    if (!goal) throw appError('GOAL_NOT_FOUND');
    return goal;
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

  private async assertTestUrl(manager: EntityManager, projectId: string, url: string) {
    const profile = await manager.findOneBy(ProjectQaProfile, { projectId });
    if (!isTestUrl(url, withEnvironmentKind(profile?.environments ?? []))) {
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
      url: `/goals?goal=${displayId.slice(1)}`,
      taskId: goal.id,
      displayId,
    });
  }

  private async after(userId: string | null, { goal, previous }: Change) {
    if (goal.status === previous) return;
    if (statusLeftQaTest(previous, goal.status)) await this.qaQueue.removeTaskFromAllQueues(goal.id);
    const project = await this.dataSource.getRepository(Project).findOneByOrFail({ id: goal.projectId });
    const actorUserId = userId ?? goal.createdById;
    if (!actorUserId) return;
    const displayId = formatTaskDisplayId(project.acronym, goal.taskNumber);
    this.activity.record({
      organizationId: project.organizationId,
      actorUserId,
      action: UserActivityAction.TASK_STATUS_CHANGED,
      entityType: 'task',
      entityId: goal.id,
      summary: `Moved task "${goal.title}" (${displayId}) from ${previous} to ${goal.status}`,
      metadata: { displayId, previousStatus: previous, status: goal.status, projectId: project.id },
    });
  }
}
