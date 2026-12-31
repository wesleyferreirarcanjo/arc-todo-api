import { Module } from '@nestjs/common';
import { AgentRunsModule } from '../agent-runs/agent-runs.module';
import { PushModule } from '../push/push.module';
import { ProjectsModule } from '../projects/projects.module';
import { QaQueueModule } from '../qa-queue/qa-queue.module';
import { TasksModule } from '../tasks/tasks.module';
import { UserActivityModule } from '../user-activity/user-activity.module';
import { BacklogService } from './backlog.service';
import { GoalBacklogController } from './goal-backlog.controller';
import { GoalJobsController } from './goal-jobs.controller';
import { GoalJobsService } from './goal-jobs.service';
import { GoalsGlobalController } from './goals-global.controller';
import { GoalsController } from './goals.controller';
import { GoalsService } from './goals.service';
import { GoalImportController } from './import/goal-import.controller';
import { GoalImportService } from './import/goal-import.service';
import { NeedsController } from './needs.controller';
import { NeedsService } from './needs.service';

@Module({
  imports: [TasksModule, ProjectsModule, QaQueueModule, UserActivityModule, AgentRunsModule, PushModule],
  controllers: [
    GoalBacklogController,
    GoalImportController,
    GoalsController,
    GoalsGlobalController,
    GoalJobsController,
    NeedsController,
  ],
  providers: [GoalsService, BacklogService, GoalImportService, GoalJobsService, NeedsService],
  exports: [GoalsService, BacklogService, GoalJobsService, NeedsService],
})
export class GoalsModule {}
