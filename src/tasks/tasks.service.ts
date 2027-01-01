import { DesignReview, reviewProjection } from '../generation/design-review.entity';
import { requireInput } from '../generation/plan';
import { ConflictException, forwardRef, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { verificationEnabled } from '../qa-runs/verification-enabled';
import { VerificationInventory } from '../qa-runs/verification-policy';
import { classicInstructions, requestedPlan, taskVerification } from './verification-plan';
import { DecisionChange, VerificationJournal } from './verification-journal';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, Repository, SelectQueryBuilder } from 'typeorm';
import {
  formatTaskDisplayId,
  parseTaskDisplayId,
} from '../common/utils/acronym.util';
import { appError } from '../errors/app-errors';
import { ProjectAccessService } from '../projects/project-access.service';
import { assistedEnabled } from '../projects/assisted-project';
import { Project } from '../projects/project.entity';
import { ProjectsService } from '../projects/projects.service';
import { MinioStorageService } from '../storage/minio-storage.service';
import { publishChange } from '../news/goal-change';
import { notifyFinished } from '../push/goal-finished';
import { PushService } from '../push/push.service';
import { QaQueueEventsService } from '../qa-queue/qa-queue-events.service';
import { QaQueueService } from '../qa-queue/qa-queue.service';
import { queuedTaskFieldsChanged } from '../qa-queue/qa-queue-sse.util';
import { statusLeftQaTest } from '../qa-queue/qa-queue.util';
import { UserActivityAction } from '../user-activity/user-activity-action.enum';
import { UserActivityService } from '../user-activity/user-activity.service';
import { BugRuntimeEvidenceService } from './bug-runtime-evidence.service';
import { fireAndForgetBugRuntimeEvidence } from './bug-runtime-evidence.util';
import { CreateTaskDto } from './dto/create-task.dto';
import { ListTasksQueryDto } from './dto/list-tasks-query.dto';
import {
  ASSIGNED_TO_ME_SQL,
  shouldFilterAssignedToMe,
} from './list-tasks-assigned-to-me.util';
import { UpdateTaskDto } from './dto/update-task.dto';
import { stageAfterStatus } from '../goals/goal-stage.util';
import { waitsForDecision } from '../goals/waits-for-decision';
import { Task } from './task.entity';
import { TaskEvidence } from './task-evidence.entity';
import { DEFAULT_TASK_CATEGORY } from './task-category.enum';
import { TaskCriticity, TaskStatus } from './task.enums';
import {
  assertTaskCategory,
  normalizeTaskMetadata,
} from './task-metadata.util';
import { TaskHistoryEntry } from './task-history-entry.entity';
import { TaskHistoryField } from './task-history-field.enum';
import {
  buildBugHistoryDrafts,
  buildTaskHistoryDrafts,
  buildAssigneeHistoryDraft,
} from './task-history.util';
import { resolveCreateAssigneeId } from './task-assignee.util';
import { cardUrl } from '../goals/goal-address.util';
import {
  computeSubtaskProgress,
  SubtaskProgress,
} from './task-hierarchy.util';
import {
  addedCheckedItemIds,
  computeQaChecklistProgress,
  normalizeQaChecklistState,
  type QaChecklistProgress,
  type QaChecklistState,
} from './task-qa-checklist.util';
import {
  resolveDescriptionFields,
  toDescriptionResponse,
} from './task-descriptions.util';

export interface TaskResponse extends Partial<Awaited<ReturnType<typeof taskVerification>>> {
  reviewOnly?: boolean;
  findingId?: string;
  auditId?: string;
  evidenceIds?: Record<string,string>;
  id: string;
  title: string;
  description: string | null;
  businessDescription: string | null;
  planCodeDescription: string | null;
  testDescription: string | null;
  status: TaskStatus;
  criticity: TaskCriticity;
  dueDate: string | null;
  projectId: string;
  createdById: string | null;
  assigneeId: string | null;
  assignee: { id: string; username: string } | null;
  parentTaskId: string | null;
  taskNumber: number;
  displayId: string;
  category: string;
  metadata: Record<string, unknown>;
  isBug: boolean;
  bugReason: string | null;
  buggedAt: string | null;
  buggedById: string | null;
  bugReportCount: number;
  bugResolveCount: number;
  qaChecklistState: QaChecklistState;
  qaChecklistProgress: QaChecklistProgress | null;
  createdAt: string;
  updatedAt: string;
  subtaskProgress?: SubtaskProgress | null;
  subtasks?: TaskResponse[];
}

export interface TaskResolveResponse {
  id: string;
  displayId: string;
  taskNumber: number;
  organizationId: string;
  projectId: string;
  title: string;
  task: TaskResponse;
}

export interface TaskWithContextResponse extends TaskResponse {
  project: {
    id: string;
    name: string;
    organizationId: string;
    color: string;
    acronym: string;
    assistedEnabled: boolean;
  };
  organization: {
    id: string;
    name: string;
    slug: string;
  };
}

@Injectable()
export class TasksService {
  private readonly logger = new Logger(TasksService.name);

  constructor(
    @InjectRepository(Task)
    private readonly tasksRepository: Repository<Task>,
    @InjectRepository(TaskHistoryEntry)
    private readonly historyRepository: Repository<TaskHistoryEntry>,
    @InjectRepository(TaskEvidence)
    private readonly evidenceRepository: Repository<TaskEvidence>,
    private readonly projectsService: ProjectsService,
    private readonly projectAccessService: ProjectAccessService,
    private readonly dataSource: DataSource,
    private readonly storageService: MinioStorageService,
    private readonly userActivityService: UserActivityService,
    private readonly pushService: PushService,
    private readonly qaQueueEvents: QaQueueEventsService,
    private readonly qaQueueService: QaQueueService,
    @Inject(forwardRef(() => BugRuntimeEvidenceService))
    private readonly bugRuntimeEvidence: BugRuntimeEvidenceService,
    private readonly config: ConfigService,
    @Optional() private readonly verificationInventory?: VerificationInventory,
  ) {}

  private async journal<T>(projectId: string, actorId: string, action: (journal: VerificationJournal) => Promise<T>) {
    await this.projectAccessService.assertProjectAccess(actorId, projectId);
    return this.dataSource.transaction(tx => action(
      new VerificationJournal(tx, projectId, actorId, this.config, this.verificationInventory),
    ));
  }

  decideTransition(change: DecisionChange) {
    return this.journal(change.projectId, change.actorId, journal => journal.decideTransition(change));
  }

  recordDecision(change: DecisionChange) {
    return this.journal(change.projectId, change.actorId, journal => journal.recordDecision(change));
  }

  previewUndo(projectId: string, actorId: string, decisionId: string) {
    return this.journal(projectId, actorId, journal => journal.undo(decisionId, false));
  }

  applyUndo(projectId: string, actorId: string, decisionId: string) {
    return this.journal(projectId, actorId, journal => journal.undo(decisionId, true));
  }

  async findAll(
    userId: string,
    orgId: string,
    projectId: string,
    query: ListTasksQueryDto = {},
  ): Promise<TaskResponse[]> {
    await this.projectsService.findOne(userId, orgId, projectId);
    const qb = this.tasksRepository
      .createQueryBuilder('task')
      .where('task.projectId = :projectId', { projectId })
      .andWhere('task.archivedInCycleId IS NULL');
    this.applyListFilters(qb, query);
    qb.orderBy('task.createdAt', 'DESC');
    this.applyListLimit(qb, query);
    const tasks = await qb.getMany();
    return this.enrichTaskResponses(tasks);
  }

  async findAllForUser(
    userId: string,
    query: ListTasksQueryDto,
  ): Promise<TaskWithContextResponse[]> {
    const qb = this.tasksRepository
      .createQueryBuilder('task')
      .innerJoinAndSelect('task.project', 'project')
      .innerJoinAndSelect('project.organization', 'organization')
      .where('task.archivedInCycleId IS NULL');

    const isAdmin = await this.projectAccessService.isAdmin(userId);
    if (!isAdmin) {
      qb.innerJoin(
        'project_members',
        'projectMember',
        'projectMember.project_id = project.id AND projectMember.user_id = :userId',
        { userId },
      );
    }

    if (query.organizationId) {
      qb.andWhere('organization.id = :organizationId', {
        organizationId: query.organizationId,
      });
    }

    if (query.projectId) {
      qb.andWhere('project.id = :projectId', { projectId: query.projectId });
    }

    if (query.criticity) {
      qb.andWhere('task.criticity = :criticity', { criticity: query.criticity });
    }

    if (query.parentTaskId) {
      qb.andWhere('task.parentTaskId = :parentTaskId', {
        parentTaskId: query.parentTaskId,
      });
    }

    if (query.category) {
      qb.andWhere('task.category = :category', { category: query.category });
    }

    if (query.isBug !== undefined) {
      qb.andWhere('task.isBug = :isBug', { isBug: query.isBug });
    }

    if (query.createdByMe) {
      qb.andWhere('task.createdById = :userId', { userId });
    }

    if (shouldFilterAssignedToMe(query.assignedToMe)) {
      qb.andWhere(ASSIGNED_TO_ME_SQL, { userId });
    }

    this.applyListFilters(qb, query);
    qb.orderBy('task.updatedAt', 'DESC');
    this.applyListLimit(qb, query);

    const tasks = await qb.getMany();
    const enriched = await this.enrichTaskResponses(tasks);

    return tasks.map((task, index) => ({
      ...enriched[index],
      project: {
        id: task.project.id,
        name: task.project.name,
        organizationId: task.project.organizationId,
        color: task.project.color,
        acronym: task.project.acronym,
        assistedEnabled: assistedEnabled(task.project),
      },
      organization: {
        id: task.project.organization.id,
        name: task.project.organization.name,
        slug: task.project.organization.slug,
      },
    }));
  }

  private applyListFilters(
    qb: SelectQueryBuilder<Task>,
    query: ListTasksQueryDto,
  ): void {
    if (query.status) {
      qb.andWhere('task.status = :listStatus', { listStatus: query.status });
    }
    if (query.parentsOnly) {
      qb.andWhere('task.parentTaskId IS NULL');
    }
    const titleQ = query.q?.trim();
    if (titleQ) {
      qb.andWhere('task.title ILIKE :titleQ', {
        titleQ: `%${titleQ}%`,
      });
    }
  }

  private applyListLimit(
    qb: SelectQueryBuilder<Task>,
    query: ListTasksQueryDto,
  ): void {
    if (query.limit) {
      qb.take(query.limit);
    }
  }

  async create(
    userId: string,
    orgId: string,
    projectId: string,
    dto: CreateTaskDto,
    bind?: (manager: EntityManager, taskId: string) => Promise<void>,
  ): Promise<TaskResponse> {
    const withPlan = requestedPlan(dto);
    if (withPlan) requireInput(dto.status !== TaskStatus.DONE);
    const { saved, acronym, verification } = await this.dataSource.transaction(async manager => {
      const result = await this.insertTask(manager,userId,orgId,projectId,dto);
      await bind?.(manager,result.saved.id);
      if (!withPlan) return { ...result, verification: {} };
      const verification = await taskVerification(manager, this.verificationInventory, projectId, userId, result.saved.id, dto);
      const manual = classicInstructions(result.saved.testDescription, verification.verificationPlan);
      if (manual !== result.saved.testDescription) {
        result.saved.testDescription = manual;
        await manager.save(result.saved);
      }
      return { ...result, verification };
    });

    this.userActivityService.record({
      organizationId: orgId,
      actorUserId: userId,
      action: UserActivityAction.TASK_CREATED,
      entityType: 'task',
      entityId: saved.id,
      summary: `Created task "${saved.title}"`,
      metadata: {
        displayId: formatTaskDisplayId(acronym, saved.taskNumber),
        projectId,
      },
    });

    const [enriched] = await this.enrichTaskResponses([saved]);
    return Object.assign(enriched, verification);
  }

  async insertTask(manager: EntityManager, userId: string, orgId: string, projectId: string, dto: CreateTaskDto) {
    const projectMeta = await this.projectsService.findOne(
      userId,
      orgId,
      projectId,
    );

    if (dto.parentTaskId) {
      await this.validateParentTask(dto.parentTaskId, projectId);
    }

    const category = dto.category ?? DEFAULT_TASK_CATEGORY;
    assertTaskCategory(category);
    const metadata = normalizeTaskMetadata(category, dto.metadata, projectId);

    let assigneeId = resolveCreateAssigneeId(
      dto.assigneeId,
      projectMeta.defaultAssigneeId,
    );
    if (assigneeId) {
      try {
        await this.projectAccessService.assertUserAssignableToProject(
          projectId,
          assigneeId,
        );
      } catch (error) {
        if (dto.assigneeId === undefined) {
          assigneeId = null;
        } else {
          throw error;
        }
      }
    }

    const project = await manager.findOne(Project, {
      where: { id: projectId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!project) {
      throw appError('PROJ_NOT_FOUND');
    }

    const taskNumber = project.nextTaskNumber;
    project.nextTaskNumber = taskNumber + 1;
    await manager.save(project);

    const descriptions = resolveDescriptionFields(dto, {
      description: null,
      businessDescription: null,
      planCodeDescription: null,
      testDescription: null,
    });

    const task = manager.create(Task, {
      title: dto.title,
      description: descriptions.description,
      businessDescription: descriptions.businessDescription,
      planCodeDescription: descriptions.planCodeDescription,
      testDescription: descriptions.testDescription,
      status: dto.status ?? TaskStatus.TODO,
      goalStage: stageAfterStatus('backlog', dto.status ?? TaskStatus.TODO),
      criticity: dto.criticity ?? TaskCriticity.MEDIUM,
      dueDate: dto.dueDate ? new Date(dto.dueDate) : null,
      projectId,
      createdById: userId,
      assigneeId,
      parentTaskId: dto.parentTaskId ?? null,
      taskNumber,
      category,
      metadata,
    });

    const savedTask = await manager.save(task);
    return { saved: savedTask, acronym: project.acronym };
  }

  private async includeReview(task: TaskResponse, userId: string) {
    if (!task.metadata.reviewOnly) return;
    const [review]: DesignReview[] = await this.dataSource.query(
      'SELECT * FROM design_reviews WHERE task_id=$1 AND project_id=$2',[task.id,task.projectId]);
    requireInput(review);
    Object.assign(task,reviewProjection(review,userId));
  }

  async resolveByIdentifier(
    userId: string,
    identifier: string,
  ): Promise<TaskResolveResponse> {
    const parsed = parseTaskDisplayId(identifier);
    if (!parsed) {
      throw appError('TASK_INVALID_ID');
    }

    const project = await this.projectsService.findByAcronym(parsed.acronym);
    if (!project) {
      throw appError('TASK_NOT_FOUND');
    }

    await this.projectAccessService.assertProjectAccess(userId, project.id);

    const task = await this.tasksRepository.findOne({
      where: {
        projectId: project.id,
        taskNumber: parsed.taskNumber,
      },
    });
    if (!task) {
      throw appError('TASK_NOT_FOUND');
    }

    const [enriched] = await this.enrichTaskResponses([task], {
      includeSubtasks: true,
    });

    await this.includeReview(enriched,userId);
    return {
      id: task.id,
      displayId: formatTaskDisplayId(project.acronym, task.taskNumber),
      taskNumber: task.taskNumber,
      organizationId: project.organizationId,
      projectId: project.id,
      title: task.title,
      task: enriched,
    };
  }

  async findOne(
    userId: string,
    orgId: string,
    projectId: string,
    taskId: string,
    version?: string,
  ): Promise<TaskResponse> {
    await this.projectsService.findOne(userId, orgId, projectId);

    const task = await this.tasksRepository.findOne({
      where: { id: taskId, projectId },
    });
    if (!task) {
      throw appError('TASK_NOT_FOUND');
    }

    const [enriched] = await this.enrichTaskResponses([task], {
      includeSubtasks: true,
    });
    await this.includeReview(enriched,userId);
    if (verificationEnabled && version !== undefined) {
      requireInput(version === '1');
      Object.assign(enriched, await this.dataSource.transaction('REPEATABLE READ', tx =>
        taskVerification(tx, this.verificationInventory, projectId, userId, taskId)));
    }
    return enriched;
  }

  async update(
    userId: string,
    orgId: string,
    projectId: string,
    taskId: string,
    dto: UpdateTaskDto,
    reviewDone?: (tx: EntityManager) => Promise<() => Promise<void>>,
  ): Promise<TaskResponse> {
    if (reviewDone) requireInput(dto.status === TaskStatus.DONE && Object.keys(dto).length === 1);
    const task = await this.findTaskEntity(userId, orgId, projectId, taskId);
    const withPlan = requestedPlan(dto);
    if (withPlan) requireInput(!task.metadata?.reviewOnly && !task.parentTaskId &&
      dto.projectId === undefined && dto.parentTaskId === undefined && dto.isBug === undefined &&
      dto.status === undefined && dto.qaChecklistState === undefined);
    if (task.metadata?.reviewOnly) {
      requireInput(!dto.isBug && !dto.parentTaskId && (!dto.projectId || dto.projectId === projectId) &&
        (!dto.category || dto.category === task.category) && (!dto.planCodeDescription || dto.planCodeDescription === task.planCodeDescription));
      delete dto.category;
      delete dto.metadata;
      delete dto.planCodeDescription;
    }
    const previousStatus = task.status;
    // Reject combined move/bug patches before any family side effects.
    const guardedDone = verificationEnabled && !!this.verificationInventory && dto.status === TaskStatus.DONE;
    if (guardedDone && !reviewDone)
      await this.guardManualDone(this.dataSource.manager, projectId, taskId);

    const nextDescriptions = resolveDescriptionFields(dto, {
      description: task.description,
      businessDescription: task.businessDescription ?? task.description,
      planCodeDescription: task.planCodeDescription,
      testDescription: task.testDescription,
    });

    const historyDrafts = [
      ...buildTaskHistoryDrafts(
        {
          title: task.title,
          description: task.businessDescription ?? task.description,
          dueDate: task.dueDate,
        },
        {
          title: dto.title,
          description:
            dto.description !== undefined ||
            dto.businessDescription !== undefined ||
            dto.planCodeDescription !== undefined ||
            dto.testDescription !== undefined
              ? nextDescriptions.businessDescription ?? undefined
              : undefined,
          dueDate: dto.dueDate,
        },
      ),
      ...buildBugHistoryDrafts(
        {
          isBug: task.isBug ?? false,
          bugReason: task.bugReason ?? null,
        },
        {
          isBug: dto.isBug,
          bugReason: dto.bugReason,
          reReport: dto.reReport,
        },
      ),
    ];

    if (dto.title !== undefined) task.title = dto.title;
    if (
      dto.description !== undefined ||
      dto.businessDescription !== undefined ||
      dto.planCodeDescription !== undefined ||
      dto.testDescription !== undefined
    ) {
      task.description = nextDescriptions.description;
      task.businessDescription = nextDescriptions.businessDescription;
      task.planCodeDescription = nextDescriptions.planCodeDescription;
      task.testDescription = nextDescriptions.testDescription;
    }
    if (dto.criticity !== undefined) task.criticity = dto.criticity;
    if (dto.dueDate !== undefined) {
      task.dueDate = dto.dueDate ? new Date(dto.dueDate) : null;
    }

    const nextCategory =
      dto.category ?? task.category ?? DEFAULT_TASK_CATEGORY;
    if (dto.category !== undefined) {
      assertTaskCategory(dto.category);
    }
    assertTaskCategory(nextCategory);
    if (dto.metadata !== undefined || dto.category !== undefined) {
      task.metadata = normalizeTaskMetadata(
        nextCategory,
        dto.metadata !== undefined ? dto.metadata : task.metadata,
        projectId, task.metadata,
      );
    }
    if (dto.category !== undefined) {
      task.category = dto.category;
    }

    if (dto.parentTaskId !== undefined) {
      if (dto.parentTaskId === task.id) {
        throw appError('TASK_SELF_PARENT');
      }
      if (dto.parentTaskId === null) {
        task.parentTaskId = null;
      } else {
        await this.validateParentTask(dto.parentTaskId, task.projectId, taskId);
        task.parentTaskId = dto.parentTaskId;
      }
    }

    if (dto.projectId !== undefined && dto.projectId !== projectId) {
      if (task.parentTaskId) {
        throw appError('TASK_MOVE_WHILE_NESTED');
      }
      await this.projectsService.findOne(userId, orgId, dto.projectId);
      if (task.assigneeId) {
        try {
          await this.projectAccessService.assertUserAssignableToProject(
            dto.projectId,
            task.assigneeId,
          );
        } catch {
          task.assigneeId = null;
        }
      }
      task.projectId = dto.projectId;
      // Systems and features belong to one project.
      task.systemId = null;
      task.featureId = null;
      await this.moveSubtasksWithParent(taskId, dto.projectId);
    }

    if (dto.status !== undefined) {
      task.status = dto.status;
    }

    if (dto.isBug !== undefined) {
      if (dto.isBug) {
        const effectiveReason =
          dto.bugReason !== undefined
            ? dto.bugReason?.trim() || null
            : task.bugReason?.trim() || null;
        if (!effectiveReason) {
          throw appError('TASK_BUG_REASON_REQUIRED');
        }
        task.isBug = true;
        task.status = TaskStatus.TODO;
        task.buggedAt = new Date();
        task.buggedById = userId;
        task.bugReason = effectiveReason;
        if (!task.parentTaskId) {
          await this.moveSubtasksToTodoWithParent(taskId);
        }
      } else {
        task.isBug = false;
        task.bugReason = null;
        task.buggedAt = null;
        task.buggedById = null;
      }
    } else if (dto.bugReason !== undefined && task.isBug) {
      task.bugReason = dto.bugReason?.trim() || null;
    }

    if (dto.status !== undefined || dto.isBug) {
      const before = task.goalStage;
      task.goalStage = stageAfterStatus(before, task.status);
      if (task.goalStage === 'ready' && before !== 'ready' && (await waitsForDecision(this.tasksRepository.manager, task.id))) {
        task.goalStage = 'discuss';
      }
    }

    let newlyChecked: string[] = [];
    if (dto.qaChecklistState !== undefined) {
      const previousChecklist = normalizeQaChecklistState(task.qaChecklistState);
      const nextChecklist = normalizeQaChecklistState(dto.qaChecklistState);
      newlyChecked = addedCheckedItemIds(previousChecklist, nextChecklist);
      task.qaChecklistState = nextChecklist as unknown as Record<string, unknown>;
    }

    if (dto.assigneeId !== undefined) {
      if (dto.assigneeId === null) {
        const assigneeDraft = buildAssigneeHistoryDraft(
          task.assigneeId ?? null,
          null,
          await this.assigneeHistoryLabel(task.assigneeId ?? null),
          null,
        );
        if (assigneeDraft) historyDrafts.push(assigneeDraft);
        task.assigneeId = null;
      } else {
        const next = await this.projectAccessService.assertUserAssignableToProject(
          task.projectId,
          dto.assigneeId,
        );
        const assigneeDraft = buildAssigneeHistoryDraft(
          task.assigneeId ?? null,
          next.id,
          await this.assigneeHistoryLabel(task.assigneeId ?? null),
          next.username,
        );
        if (assigneeDraft) historyDrafts.push(assigneeDraft);
        task.assigneeId = next.id;
      }
    }

    const { saved, verification } = withPlan
      ? await this.dataSource.transaction('SERIALIZABLE', async tx => {
          await tx.query('SELECT id FROM projects WHERE id=$1 FOR UPDATE', [projectId]);
          const [current] = await tx.query('SELECT updated_at FROM tasks WHERE id=$1 AND project_id=$2 FOR UPDATE',
            [taskId, projectId]);
          requireInput(current?.updated_at.getTime() === task.updatedAt.getTime());
          const saved = await tx.save(task);
          const verification = await taskVerification(tx, this.verificationInventory, projectId, userId, taskId, dto);
          return { saved, verification };
        })
      : guardedDone || reviewDone
        ? await this.dataSource.transaction(async tx => {
            if (reviewDone) {
              const [project] = await tx.query('SELECT organization_id FROM projects WHERE id=$1 FOR UPDATE', [projectId]);
              if (project?.organization_id !== orgId || previousStatus !== TaskStatus.QA_TEST) throw new ConflictException();
              const recordCompletion = await reviewDone(tx);
              if (await this.reviewCompletionBlock(tx, projectId, taskId, true)) throw new ConflictException();
              // The locked receipt permits one status change only. Never cascade or rewrite other task fields.
              const result = await tx.update(Task, { id: taskId, projectId, status: TaskStatus.QA_TEST }, { status: TaskStatus.DONE, goalStage: 'done' });
              if (result.affected !== 1) throw new ConflictException();
              await recordCompletion();
              return { saved: task, verification: {} };
            }
            await tx.query('SELECT id FROM projects WHERE id=$1 FOR UPDATE', [projectId]);
            await this.guardManualDone(tx, projectId, taskId);
            const saved = await tx.save(task);
            if (!saved.parentTaskId) await this.completeAllSubtasks(taskId, tx.getRepository(Task));
            return { saved, verification: {} };
          })
        : { saved: await this.tasksRepository.save(task), verification: {} };

    fireAndForgetBugRuntimeEvidence(
      dto.isBug === true,
      () =>
        this.bugRuntimeEvidence.attach({
          userId,
          orgId,
          projectId: saved.projectId,
          taskId: saved.id,
        }),
      (err) =>
        this.logger.warn(
          `Bug runtime evidence attach failed for task ${saved.id}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        ),
    );

    if (statusLeftQaTest(previousStatus, saved.status)) {
      await this.qaQueueService.removeTaskFromAllQueues(saved.id);
    }

    if (historyDrafts.length > 0) {
      const entries = historyDrafts.map((draft) =>
        this.historyRepository.create({
          taskId,
          field: draft.field,
          oldValue: draft.oldValue,
          newValue: draft.newValue,
          changedById: userId,
        }),
      );
      await this.historyRepository.save(entries);
    }

    if (!reviewDone && !guardedDone && !task.parentTaskId && dto.status === TaskStatus.DONE) {
      await this.completeAllSubtasks(taskId);
    }

    const [enriched] = await this.enrichTaskResponses([saved], {
      includeSubtasks: !reviewDone && !saved.parentTaskId,
    });

    if (dto.status !== undefined && dto.status !== previousStatus) {
      this.userActivityService.record({
        organizationId: orgId,
        actorUserId: userId,
        action: UserActivityAction.TASK_STATUS_CHANGED,
        entityType: 'task',
        entityId: taskId,
        summary: `Moved task "${saved.title}" (${enriched.displayId}) from ${previousStatus} to ${dto.status}`,
        metadata: {
          displayId: enriched.displayId,
          previousStatus,
          status: dto.status,
          projectId,
        },
      });

      const notable = dto.status === TaskStatus.QA_TEST || dto.status === TaskStatus.DONE;
      const project = notable
        ? await this.projectsService.findOne(userId, orgId, saved.projectId)
        : null;
      if (project?.goalsSince) {
        // On goals only a finished goal is news; "needs you" has its own notification.
        if (dto.status === TaskStatus.DONE && !saved.parentTaskId) {
          await publishChange(this.dataSource.manager, saved);
          void notifyFinished(this.dataSource.manager, this.pushService, saved, project.name, enriched.displayId, userId);
        }
      } else if (notable) {
        void cardUrl(this.dataSource.manager, saved.id).then((url) =>
          this.pushService.notifyUser(
            saved.createdById,
            userId,
            'status_gate',
            {
              title: `${enriched.displayId} → ${dto.status === TaskStatus.DONE ? 'Done' : 'QA Test'}`,
              body: `"${saved.title}" moved to ${dto.status === TaskStatus.DONE ? 'Done' : 'QA Test'}`,
              url,
              kind: 'status_gate',
              taskId: saved.id,
              displayId: enriched.displayId,
            },
          ),
        );
      }
    } else if (
      dto.title !== undefined ||
      dto.description !== undefined ||
      dto.businessDescription !== undefined ||
      dto.criticity !== undefined ||
      dto.dueDate !== undefined ||
      dto.category !== undefined ||
      dto.isBug === true ||
      dto.assigneeId !== undefined
    ) {
      this.userActivityService.record({
        organizationId: orgId,
        actorUserId: userId,
        action: UserActivityAction.TASK_UPDATED,
        entityType: 'task',
        entityId: taskId,
        summary: `Updated task "${saved.title}" (${enriched.displayId})`,
        metadata: { displayId: enriched.displayId, projectId },
      });
    }

    if (newlyChecked.length > 0) {
      this.userActivityService.record({
        organizationId: orgId,
        actorUserId: userId,
        action: UserActivityAction.TASK_CHECKLIST_CHECKED,
        entityType: 'task',
        entityId: taskId,
        summary:
          newlyChecked.length === 1
            ? `Checked 1 checklist item on task "${saved.title}" (${enriched.displayId})`
            : `Checked ${newlyChecked.length} checklist items on task "${saved.title}" (${enriched.displayId})`,
        metadata: {
          displayId: enriched.displayId,
          projectId,
          checkedAdded: newlyChecked,
          checkedCount: newlyChecked.length,
        },
      });
    }

    if (queuedTaskFieldsChanged(dto)) {
      void this.qaQueueEvents.emitTaskIfQueued(saved.id, {
        status: saved.status,
        qaChecklistState: saved.qaChecklistState,
        assigneeId: saved.assigneeId ?? null,
        isBug: saved.isBug ?? false,
      });
    }

    return Object.assign(enriched, verification);
  }

  async remove(
    userId: string,
    orgId: string,
    projectId: string,
    taskId: string,
  ): Promise<void> {
    const task = await this.findTaskEntity(userId, orgId, projectId, taskId);
    const project = await this.projectsService.findOne(userId, orgId, projectId);
    const displayId = formatTaskDisplayId(project.acronym, task.taskNumber);

    const subtasks = await this.tasksRepository.find({
      where: { parentTaskId: taskId },
    });
    if (subtasks.length > 0) {
      await this.tasksRepository.remove(subtasks);
    }
    await this.cleanupTaskEvidence(taskId);
    await this.tasksRepository.remove(task);

    this.userActivityService.record({
      organizationId: orgId,
      actorUserId: userId,
      action: UserActivityAction.TASK_DELETED,
      entityType: 'task',
      entityId: taskId,
      summary: `Deleted task "${task.title}" (${displayId})`,
      metadata: { displayId, projectId },
    });
  }

  private async cleanupTaskEvidence(taskId: string): Promise<void> {
    const rows = await this.evidenceRepository.find({ where: { taskId } });
    if (rows.length === 0) {
      return;
    }

    await this.storageService.deleteObjects(
      rows.map((row) => ({ objectKey: row.objectKey, bucket: row.bucket })),
    );
    await this.evidenceRepository.remove(rows);
  }

  private async findTaskEntity(
    userId: string,
    orgId: string,
    projectId: string,
    taskId: string,
  ): Promise<Task> {
    await this.projectsService.findOne(userId, orgId, projectId);
    const task = await this.tasksRepository.findOne({
      where: { id: taskId, projectId },
    });
    if (!task) {
      throw appError('TASK_NOT_FOUND');
    }
    return task;
  }

  private async validateParentTask(
    parentTaskId: string,
    projectId: string,
    taskId?: string,
  ): Promise<Task> {
    const parent = await this.tasksRepository.findOne({
      where: { id: parentTaskId, projectId },
    });
    if (!parent) {
      throw appError('TASK_PARENT_MISSING');
    }
    if (parent.parentTaskId) {
      throw appError('TASK_NESTED_SUBTASK');
    }
    if (taskId && parentTaskId === taskId) {
      throw appError('TASK_SELF_PARENT');
    }
    return parent;
  }

  private async moveSubtasksWithParent(
    parentTaskId: string,
    projectId: string,
  ): Promise<void> {
    await this.tasksRepository.update(
      { parentTaskId },
      { projectId },
    );
  }

  private async moveSubtasksToTodoWithParent(parentTaskId: string): Promise<void> {
    const subtasks = await this.tasksRepository.find({
      where: { parentTaskId },
    });
    if (subtasks.length === 0) {
      return;
    }

    for (const subtask of subtasks) {
      if (subtask.status !== TaskStatus.TODO) {
        subtask.status = TaskStatus.TODO;
        subtask.goalStage = stageAfterStatus(subtask.goalStage, TaskStatus.TODO);
      }
    }
    await this.tasksRepository.save(subtasks);
  }

  async reviewCompletionBlock(tx: EntityManager, projectId: string, taskId: string, lock: boolean) {
    const children = await tx.query('SELECT status FROM tasks WHERE parent_task_id=$1' + (lock ? ' FOR UPDATE' : ''), [taskId]);
    if (children.some((child: { status: string }) => child.status !== TaskStatus.DONE)) return 'open-subtasks';
    if (verificationEnabled && this.verificationInventory && await this.protectedDone(tx, projectId, taskId))
      return 'completion-guard';
  }

  async guardManualDone(tx: EntityManager, projectId: string, taskId: string) {
    if (!verificationEnabled || !this.verificationInventory) return;
    requireInput(!await this.protectedDone(tx, projectId, taskId));
  }

  private async protectedDone(tx: EntityManager, projectId: string, taskId: string) {
    const [protectedPlan] = await tx.query(`SELECT 1 FROM projects p
      WHERE p.id=$1 AND lower(trim(p.acronym)) <> 'arj'
        AND p.verification_policy @> '{"mode":"automated","stopped":false}'::jsonb
        AND EXISTS (SELECT 1 FROM verification_plans v JOIN tasks t ON t.id=v.task_id
          WHERE v.project_id=p.id AND (t.id=$2 OR t.parent_task_id=$2))`, [projectId, taskId]);
    return !!protectedPlan;
  }

  async completeAllSubtasks(parentTaskId: string, repository = this.tasksRepository): Promise<void> {
    const subtasks = await repository.find({
      where: { parentTaskId },
    });
    const openSubtasks = subtasks.filter(
      (subtask) => subtask.status !== TaskStatus.DONE,
    );
    if (openSubtasks.length === 0) {
      return;
    }
    for (const subtask of openSubtasks) {
      subtask.status = TaskStatus.DONE;
      subtask.goalStage = 'done';
    }
    await repository.save(openSubtasks);
  }

  private toTaskResponse(
    task: Task,
    projectAcronym: string,
    assignees: Map<string, { id: string; username: string }> = new Map(),
  ): TaskResponse {
    const descriptions = toDescriptionResponse(task);
    return {
      id: task.id,
      title: task.title,
      description: descriptions.description,
      businessDescription: descriptions.businessDescription,
      planCodeDescription: descriptions.planCodeDescription,
      testDescription: descriptions.testDescription,
      status: task.status,
      criticity: task.criticity,
      dueDate: task.dueDate ? task.dueDate.toISOString() : null,
      projectId: task.projectId,
      createdById: task.createdById,
      assigneeId: task.assigneeId ?? null,
      assignee: assignees.get(task.assigneeId ?? '') ?? null,
      parentTaskId: task.parentTaskId,
      taskNumber: task.taskNumber,
      displayId: formatTaskDisplayId(projectAcronym, task.taskNumber),
      category: task.category ?? DEFAULT_TASK_CATEGORY,
      metadata: task.metadata ?? {},
      ...(task.projectId === process.env.ARC_REVIEW_PROJECT_ID && { inboxWorkflow: true }),
      isBug: task.isBug ?? false,
      bugReason: task.bugReason ?? null,
      buggedAt: task.buggedAt ? task.buggedAt.toISOString() : null,
      buggedById: task.buggedById ?? null,
      bugReportCount: 0,
      bugResolveCount: 0,
      qaChecklistState: normalizeQaChecklistState(task.qaChecklistState),
      qaChecklistProgress: computeQaChecklistProgress(
        task.testDescription,
        normalizeQaChecklistState(task.qaChecklistState),
      ),
      createdAt: task.createdAt.toISOString(),
      updatedAt: task.updatedAt.toISOString(),
    };
  }

  private async loadBugCycleCounts(
    taskIds: string[],
  ): Promise<Map<string, { bugReportCount: number; bugResolveCount: number }>> {
    const countsByTaskId = new Map<
      string,
      { bugReportCount: number; bugResolveCount: number }
    >();
    if (taskIds.length === 0) {
      return countsByTaskId;
    }

    const rows: Array<{
      taskId: string;
      newValue: string | null;
      count: string;
    }> = await this.historyRepository
      .createQueryBuilder('history')
      .select('history.task_id', 'taskId')
      .addSelect('history.new_value', 'newValue')
      .addSelect('COUNT(*)', 'count')
      .where('history.task_id IN (:...taskIds)', { taskIds })
      .andWhere('history.field = :field', { field: TaskHistoryField.IS_BUG })
      .groupBy('history.task_id')
      .addGroupBy('history.new_value')
      .getRawMany();

    for (const row of rows) {
      const current = countsByTaskId.get(row.taskId) ?? {
        bugReportCount: 0,
        bugResolveCount: 0,
      };
      const n = Number(row.count) || 0;
      if (row.newValue === 'true') {
        current.bugReportCount = n;
      } else if (row.newValue === 'false') {
        current.bugResolveCount = n;
      }
      countsByTaskId.set(row.taskId, current);
    }

    return countsByTaskId;
  }

  private applyBugCycleCounts(
    response: TaskResponse,
    countsByTaskId: Map<
      string,
      { bugReportCount: number; bugResolveCount: number }
    >,
  ): TaskResponse {
    const counts = countsByTaskId.get(response.id);
    response.bugReportCount = counts?.bugReportCount ?? 0;
    response.bugResolveCount = counts?.bugResolveCount ?? 0;
    return response;
  }

  private async enrichTaskResponses(
    tasks: Task[],
    options: { includeSubtasks?: boolean } = {},
  ): Promise<TaskResponse[]> {
    if (tasks.length === 0) {
      return [];
    }

    const parentIds = tasks
      .filter((task) => !task.parentTaskId)
      .map((task) => task.id);

    const subtasksByParent = new Map<string, Task[]>();
    let allSubtasks: Task[] = [];
    if (parentIds.length > 0) {
      allSubtasks = await this.tasksRepository.find({
        where: { parentTaskId: In(parentIds) },
        order: { createdAt: 'ASC' },
      });
      for (const subtask of allSubtasks) {
        const parentId = subtask.parentTaskId!;
        const group = subtasksByParent.get(parentId) ?? [];
        group.push(subtask);
        subtasksByParent.set(parentId, group);
      }
    }

    const projectIds = [
      ...new Set([
        ...tasks.map((task) => task.projectId),
        ...allSubtasks.map((subtask) => subtask.projectId),
      ]),
    ];
    const acronymsByProjectId =
      await this.projectsService.findAcronymsByIds(projectIds);

    const allTaskIds = [
      ...new Set([
        ...tasks.map((task) => task.id),
        ...allSubtasks.map((subtask) => subtask.id),
      ]),
    ];
    const bugCountsByTaskId = await this.loadBugCycleCounts(allTaskIds);
    const assigneeIds = [
      ...tasks.map((task) => task.assigneeId),
      ...allSubtasks.map((subtask) => subtask.assigneeId),
    ].filter((id): id is string => Boolean(id));
    const assignees =
      await this.projectAccessService.findPublicUsersByIds(assigneeIds);

    return tasks.map((task) => {
      const acronym = acronymsByProjectId.get(task.projectId);
      if (!acronym) {
        throw appError('PROJ_MISSING_FOR_TASK');
      }

      const response = this.applyBugCycleCounts(
        this.toTaskResponse(task, acronym, assignees),
        bugCountsByTaskId,
      );
      if (task.parentTaskId) {
        return response;
      }

      const children = subtasksByParent.get(task.id) ?? [];
      if (children.length === 0) {
        return response;
      }

      response.subtaskProgress = computeSubtaskProgress(children);
      if (options.includeSubtasks) {
        response.subtasks = children.map((child) => {
          const childAcronym = acronymsByProjectId.get(child.projectId);
          if (!childAcronym) {
            throw appError('PROJ_MISSING_FOR_TASK');
          }
          return this.applyBugCycleCounts(
            this.toTaskResponse(child, childAcronym, assignees),
            bugCountsByTaskId,
          );
        });
      }
      return response;
    });
  }

  private async assigneeHistoryLabel(
    assigneeId: string | null,
  ): Promise<string | null> {
    if (!assigneeId) {
      return null;
    }
    const users = await this.projectAccessService.findPublicUsersByIds([
      assigneeId,
    ]);
    return users.get(assigneeId)?.username ?? assigneeId;
  }
}
