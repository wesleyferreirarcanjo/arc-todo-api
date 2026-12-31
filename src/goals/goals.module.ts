import { Module } from '@nestjs/common';
import { ProjectsModule } from '../projects/projects.module';
import { QaQueueModule } from '../qa-queue/qa-queue.module';
import { TasksModule } from '../tasks/tasks.module';
import { UserActivityModule } from '../user-activity/user-activity.module';
import { BacklogService } from './backlog.service';
import { GoalBacklogController } from './goal-backlog.controller';
import { GoalsGlobalController } from './goals-global.controller';
import { GoalsController } from './goals.controller';
import { GoalsService } from './goals.service';
import { GoalImportController } from './import/goal-import.controller';
import { GoalImportService } from './import/goal-import.service';

@Module({
  imports: [TasksModule, ProjectsModule, QaQueueModule, UserActivityModule],
  controllers: [GoalBacklogController, GoalImportController, GoalsController, GoalsGlobalController],
  providers: [GoalsService, BacklogService, GoalImportService],
  exports: [GoalsService, BacklogService],
})
export class GoalsModule {}
