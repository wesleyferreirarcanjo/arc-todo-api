import { Module } from '@nestjs/common';
import { AgentRunsModule } from '../agent-runs/agent-runs.module';
import { PushModule } from '../push/push.module';
import { ProjectsModule } from '../projects/projects.module';
import { QaQueueModule } from '../qa-queue/qa-queue.module';
import { TasksModule } from '../tasks/tasks.module';
import { UserActivityModule } from '../user-activity/user-activity.module';
import { GoalJobsController } from './goal-jobs.controller';
import { GoalJobsService } from './goal-jobs.service';
import { GoalsGlobalController } from './goals-global.controller';
import { GoalsController } from './goals.controller';
import { GoalsService } from './goals.service';
import { NeedsController } from './needs.controller';
import { NeedsService } from './needs.service';

@Module({
  imports: [TasksModule, ProjectsModule, QaQueueModule, UserActivityModule, AgentRunsModule, PushModule],
  controllers: [GoalsController, GoalsGlobalController, GoalJobsController, NeedsController],
  providers: [GoalsService, GoalJobsService, NeedsService],
  exports: [GoalsService, GoalJobsService, NeedsService],
})
export class GoalsModule {}
