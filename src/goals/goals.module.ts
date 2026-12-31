import { Module } from '@nestjs/common';
import { AgentRunsModule } from '../agent-runs/agent-runs.module';
import { ProjectsModule } from '../projects/projects.module';
import { QaQueueModule } from '../qa-queue/qa-queue.module';
import { TasksModule } from '../tasks/tasks.module';
import { UserActivityModule } from '../user-activity/user-activity.module';
import { GoalJobsController } from './goal-jobs.controller';
import { GoalJobsService } from './goal-jobs.service';
import { GoalsGlobalController } from './goals-global.controller';
import { GoalsController } from './goals.controller';
import { GoalsService } from './goals.service';

@Module({
  imports: [TasksModule, ProjectsModule, QaQueueModule, UserActivityModule, AgentRunsModule],
  controllers: [GoalsController, GoalsGlobalController, GoalJobsController],
  providers: [GoalsService, GoalJobsService],
  exports: [GoalsService, GoalJobsService],
})
export class GoalsModule {}
