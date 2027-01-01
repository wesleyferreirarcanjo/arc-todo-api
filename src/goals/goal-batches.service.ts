import { Injectable } from '@nestjs/common';
import { DataSource, In, IsNull, Not } from 'typeorm';
import { appError } from '../errors/app-errors';
import { Project } from '../projects/project.entity';
import { ProjectAccessService } from '../projects/project-access.service';
import { ProjectsService } from '../projects/projects.service';
import { Task } from '../tasks/task.entity';
import { agentModelsOf } from './agent-models.service';
import type { AgentModels } from './agent-models.util';
import type { CreateBatchDto, StartGoalsDto, TakeBatchDto } from './dto/goal-batch.dto';
import { GoalBatch } from './goal-batch.entity';
import { GoalLine } from './goal-line.entity';
import type { GoalCard } from './goal-view.util';
import { GoalsEventsService } from './goals-events.service';
import { GoalsService } from './goals.service';
import { assertOnGoals } from './on-goals';
import { runPlan, startText, type StartTool } from './start-text.util';

export type Caller = { id: string; username: string };

export type StartedGoal = {
  number: string;
  title: string;
  stage: GoalCard['stage'];
  /** The finish line. */
  lines: string[];
  size?: string;
  touches?: string[];
  /** Waits for the second check: take it with `take_job(check=true)`, or paste `check_text` in a new session. */
  check?: true;
  check_text?: string;
  /** Why it is not to be started now. */
  left_out?: string;
};

export type StartAnswer =
  | {
      batch_id: string;
      project: string;
      agents: number;
      /** What the helpers of this person in this project run on. */
      agentModels: Required<AgentModels>;
      goals: StartedGoal[];
      /** Groups run at the same time; the goals of one group one after another. */
      now: string[][];
      later: { goal: string; waitsFor: string[] }[];
    }
  | { none: 'nothing_ready' }
  | { none: 'taken'; holder: string; takenAt: string; goals: { number: string; title: string; stage: string }[] };

/** What a PC that works on goals by itself gets. */
export type NextGoal =
  | { goal: { id: string; number: string; title: string; project: string }; text: string }
  | { none: 'nothing_ready' };

const MAX_GOALS = 50;
/** The most the batches table takes. */
const MAX_BATCH_AGENTS = 1000;

const needsCheck = (card: GoalCard) => card.reason === 'Waiting for a second check';

/** Ready, or waiting for its second check. A goal that waits for another is picked and starts later. */
const startable = (card: GoalCard) => !card.stopped && !card.need && (card.stage === 'ready' || needsCheck(card));

function toolOf(agentName: string): StartTool {
  if (/codex/i.test(agentName)) return 'codex';
  return /claude/i.test(agentName) ? 'claude_code' : 'other';
}

@Injectable()
export class GoalBatchesService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly projects: ProjectsService,
    private readonly access: ProjectAccessService,
    private readonly goals: GoalsService,
    private readonly events: GoalsEventsService,
  ) {}

  /** Saves the person's pick and answers with the text to paste. */
  async create(userId: string, orgId: string, projectId: string, dto: CreateBatchDto) {
    const project = await this.projects.findOne(userId, orgId, projectId);
    assertOnGoals(project);
    const cards = await this.picked(project, dto.goal_ids);
    const batch = await this.insert(project, userId, cards, dto.tool);
    return { id: batch.id, text: this.textOf(project, batch, cards), waiting: this.waiting(cards) };
  }

  async findOne(userId: string, orgId: string, projectId: string, batchId: string) {
    const project = await this.projects.findOne(userId, orgId, projectId);
    const batch = await this.dataSource.getRepository(GoalBatch).findOneBy({ id: batchId, projectId });
    if (!batch) throw appError('GOAL_BATCH_NOT_FOUND');
    const cards = await this.cardsOf(project, batch.taskIds);
    return {
      id: batch.id,
      tool: batch.tool,
      agents: batch.agents,
      createdAt: batch.createdAt.toISOString(),
      takenAt: batch.takenAt?.toISOString() ?? null,
      takenBy: batch.takenBy,
      text: this.textOf(project, batch, cards),
      waiting: this.waiting(cards),
      goals: cards,
    };
  }

  /** An agent takes a batch once. */
  async take(user: Caller, batchId: string, dto: TakeBatchDto): Promise<StartAnswer> {
    const repository = this.dataSource.getRepository(GoalBatch);
    const batch = await repository.findOneBy({ id: batchId });
    if (!batch) throw appError('GOAL_BATCH_NOT_FOUND');
    const project = await this.access.assertProjectAccess(user.id, batch.projectId);
    assertOnGoals(project);
    if (dto.project_id && dto.project_id !== project.id) {
      throw appError(
        'GOAL_BATCH_OTHER_PROJECT',
        `This batch belongs to project ${project.acronym} (${project.name}). Nothing was changed: paste it in that project's folder.`,
      );
    }
    // One conditional write decides who takes it.
    const { affected } = await repository.update(
      { id: batch.id, takenAt: IsNull() },
      { takenAt: new Date(), takenBy: `${dto.agent_name} (${user.username})` },
    );
    const cards = await this.cardsOf(project, batch.taskIds);
    if (!affected) {
      const taken = await repository.findOneByOrFail({ id: batch.id });
      return {
        none: 'taken',
        holder: taken.takenBy!,
        takenAt: taken.takenAt!.toISOString(),
        goals: cards.map((card) => ({ number: card.displayId, title: card.title, stage: card.stage })),
      };
    }
    return this.answer(user.id, project, batch, cards);
  }

  /** A batch made and taken in one call: the named goals, a system's or a kind's, else the next one. */
  async start(user: Caller, orgId: string, projectId: string, dto: StartGoalsDto): Promise<StartAnswer> {
    const project = await this.projects.findOne(user.id, orgId, projectId);
    assertOnGoals(project);
    const cards = dto.goal_ids ? await this.picked(project, dto.goal_ids) : await this.readyGoals(project, dto);
    if (!cards.length) return { none: 'nothing_ready' };
    const batch = await this.insert(project, user.id, cards, toolOf(dto.agent_name), {
      takenAt: new Date(),
      takenBy: `${dto.agent_name} (${user.username})`,
    });
    return this.answer(user.id, project, batch, cards);
  }

  /**
   * The next goal of these projects that can start, or the named one. Changes nothing: the AI takes it with
   * `take_job`, which stays the only rule for who holds a goal.
   */
  async nextFor(userId: string, want: { projects: string[]; goal_id?: string; tool: StartTool }): Promise<NextGoal> {
    const open = (await this.access.listAccessibleProjects(userId)).filter((project) => project.goalsSince);
    const named = want.projects.map((name) => name.toLowerCase());
    const allowed = [...new Set(named)].flatMap((name) => open.filter((project) => project.acronym.toLowerCase() === name));
    for (const project of allowed) {
      const cards = want.goal_id
        ? (await this.cardsOf(project, [want.goal_id])).filter((card) => startable(card) && (card.canStart || needsCheck(card)))
        : await this.readyGoals(project, {});
      const card = cards[0];
      if (!card) continue;
      return {
        goal: { id: card.id, number: card.displayId, title: card.title, project: project.acronym },
        text: this.textOf(project, { id: card.id, tool: want.tool }, [card]),
      };
    }
    return { none: 'nothing_ready' };
  }

  async stateFor(userId: string, goalId: string) {
    const goal = await this.dataSource.getRepository(Task).findOneBy({ id: goalId, parentTaskId: IsNull() });
    if (!goal) throw appError('GOAL_NOT_FOUND');
    const project = await this.access.assertProjectAccess(userId, goal.projectId);
    const [card] = await this.goals.cards([goal], [project]);
    return { stage: card.stage, stopped: card.stopped, needsYou: !!card.need, check: needsCheck(card) };
  }

  /** Ready goals in the person's order. With no filter only the next one that can start. */
  private async readyGoals(project: Project, { system_id, kind }: Pick<StartGoalsDto, 'system_id' | 'kind'>): Promise<GoalCard[]> {
    const query = this.dataSource.getRepository(Task).createQueryBuilder('task')
      .where(`task.projectId = :projectId AND task.parentTaskId IS NULL AND task.archivedInCycleId IS NULL
        AND task.goalStage = 'ready' AND NOT task.stopped`, { projectId: project.id });
    if (system_id) query.andWhere('(task.systemId = :system_id OR task.featureId = :system_id)', { system_id });
    if (kind) query.andWhere('task.isBug = :bug', { bug: kind === 'bug' });
    const rows = await query.orderBy('task.goalPosition', 'ASC', 'NULLS LAST').addOrderBy('task.taskNumber', 'ASC').getMany();
    const cards = await this.goals.cards(rows, [project]);
    if (system_id || kind) return cards.filter(startable).slice(0, MAX_GOALS);
    return cards.filter((card) => card.canStart).slice(0, 1);
  }

  /** The goals the caller named, in that order. All of them or none. */
  private async picked(project: Project, ids: string[]): Promise<GoalCard[]> {
    const wanted = [...new Set(ids)];
    const cards = await this.cardsOf(project, wanted);
    if (cards.length !== wanted.length) throw appError('GOAL_BATCH_OTHER_PROJECT');
    const refused = cards.filter((card) => !startable(card));
    if (refused.length) {
      throw appError(
        'GOAL_BATCH_NOT_READY',
        `Not ready to start: ${refused.map((card) => card.displayId).join(', ')}. A goal in work is continued with take_job.`,
        { goalIds: refused.map((card) => card.id) },
      );
    }
    return cards;
  }

  /** Cards of the project's goals among these ids, in the order of the ids. */
  private async cardsOf(project: Project, ids: string[]): Promise<GoalCard[]> {
    const rows = await this.dataSource.getRepository(Task).findBy({ id: In(ids), projectId: project.id, parentTaskId: IsNull() });
    const cards = new Map((await this.goals.cards(rows, [project])).map((card) => [card.id, card]));
    return ids.flatMap((id) => cards.get(id) ?? []);
  }

  private async insert(
    project: Project,
    userId: string,
    cards: GoalCard[],
    tool: StartTool,
    taken: Partial<Pick<GoalBatch, 'takenAt' | 'takenBy'>> = {},
  ): Promise<GoalBatch> {
    const rows = await this.dataSource.getRepository(Task).findBy({ id: In(cards.map((card) => card.id)) });
    // ponytail: 50 goals of 100 agents each pass what the table takes; raise its CHECK if that ever matters.
    const agents = Math.min(rows.reduce((sum, row) => sum + (row.goalAgents ?? 1), 0), MAX_BATCH_AGENTS);
    const repository = this.dataSource.getRepository(GoalBatch);
    const batch = await repository.save(
      repository.create({ projectId: project.id, taskIds: cards.map((card) => card.id), tool, agents, createdById: userId, ...taken }),
    );
    return batch;
  }

  private async answer(userId: string, project: Project, batch: GoalBatch, cards: GoalCard[]): Promise<StartAnswer> {
    const ids = cards.map((card) => card.id);
    const manager = this.dataSource.manager;
    const [rows, lines] = ids.length
      ? await Promise.all([
          manager.find(Task, { where: [{ id: In(ids) }, { parentTaskId: In(ids), goalStage: Not('done') }] }),
          manager.find(GoalLine, { where: { taskId: In(ids) }, order: { position: 'ASC' } }),
        ])
      : [[], []];
    // A goal changes what it names and what its unfinished steps name: take_job refuses on either.
    const touches = new Map(
      ids.map((id) => [id, [...new Set(rows.flatMap((row) => (row.id === id || row.parentTaskId === id ? (row.touches ?? []) : [])))]]),
    );
    const goals: StartedGoal[] = cards.map((card) => {
      const check = needsCheck(card);
      const leftOut = card.stopped ? 'stopped by the person' : card.need ? 'needs the person' : !startable(card) ? card.stage : null;
      return {
        number: card.displayId,
        title: card.title,
        stage: card.stage,
        lines: lines.filter((line) => line.taskId === card.id).map((line) => line.text),
        ...(card.size && { size: card.size }),
        ...(touches.get(card.id)?.length && { touches: touches.get(card.id) }),
        ...(check && {
          check: true as const,
          check_text: startText({
            project: project.acronym,
            goals: [{ displayId: card.displayId, title: card.title, check }],
            batchId: batch.id,
            tool: batch.tool,
          }),
        }),
        ...(leftOut && { left_out: leftOut }),
      };
    });
    const plan = runPlan(
      cards.filter(startable).map((card) => ({
        displayId: card.displayId,
        touches: touches.get(card.id) ?? [],
        waitsFor: needsCheck(card) ? [] : card.waitsFor,
        check: needsCheck(card),
      })),
    );
    // The page shows the goals as taken.
    this.announce(project.id, cards);
    return {
      batch_id: batch.id,
      project: project.acronym,
      agents: batch.agents,
      agentModels: (await agentModelsOf(manager, userId, project.id)).effective,
      goals,
      now: plan.now.map((group) => group.map((goal) => goal.displayId)),
      later: plan.later.map(({ goal, waitsFor }) => ({ goal: goal.displayId, waitsFor })),
    };
  }

  private announce(projectId: string, cards: GoalCard[]) {
    for (const card of cards) this.events.goal(projectId, card.id);
  }

  private textOf(project: Project, batch: Pick<GoalBatch, 'id' | 'tool'>, cards: GoalCard[]): string {
    return startText({
      project: project.acronym,
      goals: cards.map((card) => ({ displayId: card.displayId, title: card.title, check: needsCheck(card) })),
      batchId: batch.id,
      tool: batch.tool,
    });
  }

  private waiting(cards: GoalCard[]) {
    return cards
      .filter((card) => !needsCheck(card) && card.waitsFor.length)
      .map((card) => ({ displayId: card.displayId, for: card.waitsFor }));
  }
}
