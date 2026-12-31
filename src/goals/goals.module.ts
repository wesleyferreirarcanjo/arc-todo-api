import { Module } from '@nestjs/common';
import { PushModule } from '../push/push.module';
import { AgentRunsModule } from '../agent-runs/agent-runs.module';
import { ProjectsModule } from '../projects/projects.module';
import { QaQueueModule } from '../qa-queue/qa-queue.module';
import { TasksModule } from '../tasks/tasks.module';
import { UserActivityModule } from '../user-activity/user-activity.module';
import { GoalPlanController } from './goal-plan.controller';
import { BacklogService } from './backlog.service';
import { GoalBacklogController } from './goal-backlog.controller';
import { GoalBatchesController } from './goal-batches.controller';
import { GoalBatchesService } from './goal-batches.service';
import { GoalJobsController } from './goal-jobs.controller';
import { GoalJobsService } from './goal-jobs.service';
import { GoalLinksController } from './goal-links.controller';
import { GoalLinksService } from './goal-links.service';
import { GoalsGlobalController } from './goals-global.controller';
import { GoalsController } from './goals.controller';
import { GoalsService } from './goals.service';
import { GoalImportController } from './import/goal-import.controller';
import { GoalImportService } from './import/goal-import.service';
import { NeedsController } from './needs.controller';
import { NeedsService } from './needs.service';

@Module({
  imports: [TasksModule, ProjectsModule, QaQueueModule, UserActivityModule, PushModule, AgentRunsModule],
  controllers: [
    GoalBacklogController,
    GoalBatchesController,
    GoalImportController,
    GoalJobsController,
    GoalLinksController,
    GoalsController,
    GoalsGlobalController,
    NeedsController,
    GoalPlanController,
  ],
  providers: [
    GoalsService, BacklogService, GoalImportService, GoalJobsService, GoalLinksService, GoalBatchesService, NeedsService,
  ],
  exports: [GoalsService, BacklogService, GoalJobsService, NeedsService],
})
export class GoalsModule {}
