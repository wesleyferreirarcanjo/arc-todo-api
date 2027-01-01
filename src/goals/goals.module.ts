import { Module } from '@nestjs/common';
import { AgentRunsModule } from '../agent-runs/agent-runs.module';
import { ObserverModule } from '../observer/observer.module';
import { PushModule } from '../push/push.module';
import { ProjectsModule } from '../projects/projects.module';
import { QaQueueModule } from '../qa-queue/qa-queue.module';
import { TasksModule } from '../tasks/tasks.module';
import { UserActivityModule } from '../user-activity/user-activity.module';
import { AgentModelsController } from './agent-models.controller';
import { AgentModelsService } from './agent-models.service';
import { BacklogService } from './backlog.service';
import { GoalBacklogController } from './goal-backlog.controller';
import { GoalBatchesController } from './goal-batches.controller';
import { GoalBatchesService } from './goal-batches.service';
import { GoalPlanController } from './goal-plan.controller';
import { GoalJobsController } from './goal-jobs.controller';
import { GoalJobsService } from './goal-jobs.service';
import { GoalLinksController } from './goal-links.controller';
import { GoalLinksService } from './goal-links.service';
import { GoalsGlobalController } from './goals-global.controller';
import { GoalsController } from './goals.controller';
import { GoalsService } from './goals.service';
import { LiveErrorsScheduler } from './live-errors.scheduler';
import { GoalImportController } from './import/goal-import.controller';
import { GoalImportService } from './import/goal-import.service';
import { NeedsController } from './needs.controller';
import { NeedsService } from './needs.service';

@Module({
  imports: [TasksModule, ProjectsModule, QaQueueModule, UserActivityModule, AgentRunsModule, PushModule, ObserverModule],
  controllers: [
    AgentModelsController,
    GoalBacklogController,
    GoalBatchesController,
    GoalImportController,
    GoalJobsController,
    GoalLinksController,
    GoalsController,
    GoalsGlobalController,
    NeedsController, GoalPlanController,
  ],
  providers: [
    AgentModelsService,
    GoalsService,
    BacklogService,
    GoalImportService,
    GoalJobsService,
    GoalLinksService,
    GoalBatchesService,
    NeedsService,
    LiveErrorsScheduler,
  ],
  exports: [GoalsService, BacklogService, GoalBatchesService, GoalJobsService, NeedsService],
})
export class GoalsModule {}
