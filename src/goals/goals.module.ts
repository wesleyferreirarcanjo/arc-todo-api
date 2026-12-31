import { Module } from '@nestjs/common';
import { AgentRunsModule } from '../agent-runs/agent-runs.module';
import { ProjectsModule } from '../projects/projects.module';
import { QaQueueModule } from '../qa-queue/qa-queue.module';
import { TasksModule } from '../tasks/tasks.module';
import { UserActivityModule } from '../user-activity/user-activity.module';
import { BacklogService } from './backlog.service';
import { GoalBacklogController } from './goal-backlog.controller';
import { GoalBatchesController } from './goal-batches.controller';
import { GoalBatchesService } from './goal-batches.service';
import { GoalJobsController } from './goal-jobs.controller';
import { GoalJobsService } from './goal-jobs.service';
import { GoalsGlobalController } from './goals-global.controller';
import { GoalsController } from './goals.controller';
import { GoalsService } from './goals.service';
import { GoalImportController } from './import/goal-import.controller';
import { GoalImportService } from './import/goal-import.service';

@Module({
  imports: [TasksModule, ProjectsModule, QaQueueModule, UserActivityModule, AgentRunsModule],
  controllers: [
    GoalBacklogController, GoalImportController, GoalJobsController, GoalsController, GoalsGlobalController,
    GoalBatchesController,
  ],
  providers: [GoalsService, BacklogService, GoalImportService, GoalJobsService, GoalBatchesService],
  exports: [GoalsService, BacklogService, GoalJobsService],
})
export class GoalsModule {}
