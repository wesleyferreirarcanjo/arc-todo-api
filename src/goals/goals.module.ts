import { Module } from '@nestjs/common';
import { ProjectsModule } from '../projects/projects.module';
import { QaQueueModule } from '../qa-queue/qa-queue.module';
import { TasksModule } from '../tasks/tasks.module';
import { UserActivityModule } from '../user-activity/user-activity.module';
import { GoalLinksController } from './goal-links.controller';
import { GoalLinksService } from './goal-links.service';
import { GoalsGlobalController } from './goals-global.controller';
import { GoalsController } from './goals.controller';
import { GoalsService } from './goals.service';

@Module({
  imports: [TasksModule, ProjectsModule, QaQueueModule, UserActivityModule],
  controllers: [GoalsController, GoalsGlobalController, GoalLinksController],
  providers: [GoalsService, GoalLinksService],
  exports: [GoalsService],
})
export class GoalsModule {}
