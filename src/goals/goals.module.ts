import { Module } from '@nestjs/common';
import { PushModule } from '../push/push.module';
import { ProjectsModule } from '../projects/projects.module';
import { QaQueueModule } from '../qa-queue/qa-queue.module';
import { TasksModule } from '../tasks/tasks.module';
import { UserActivityModule } from '../user-activity/user-activity.module';
import { GoalPlanController } from './goal-plan.controller';
import { GoalsGlobalController } from './goals-global.controller';
import { GoalsController } from './goals.controller';
import { GoalsService } from './goals.service';
import { GoalImportController } from './import/goal-import.controller';
import { GoalImportService } from './import/goal-import.service';
import { NeedsController } from './needs.controller';
import { NeedsService } from './needs.service';

@Module({
  imports: [TasksModule, ProjectsModule, QaQueueModule, UserActivityModule, PushModule],
  controllers: [GoalsController, GoalsGlobalController, GoalImportController, NeedsController, GoalPlanController],
  providers: [GoalsService, GoalImportService, NeedsService],
  exports: [GoalsService, NeedsService],
})
export class GoalsModule {}
