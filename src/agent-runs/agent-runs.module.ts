import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { GoalsEventsService } from '../goals/goals-events.service';
import { ProjectDesign } from '../design/project-design.entity';
import { ProjectDesignPage } from '../design/project-design-page.entity';
import { Project } from '../projects/project.entity';
import { ProjectsModule } from '../projects/projects.module';
import { Task } from '../tasks/task.entity';
import { User } from '../users/user.entity';
import { AgentRun } from './agent-run.entity';
import { AgentRunsEventsService } from './agent-runs-events.service';
import { AgentRunsController, AgentRunsHeartbeatController, AgentSignalController } from './agent-runs.controller';
import { AgentRunsService } from './agent-runs.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([AgentRun, Task, Project, ProjectDesignPage, ProjectDesign, User]),
    ProjectsModule,
  ],
  controllers: [AgentRunsHeartbeatController, AgentSignalController, AgentRunsController],
  providers: [AgentRunsService, AgentRunsEventsService, GoalsEventsService],
  exports: [AgentRunsEventsService, GoalsEventsService],
})
export class AgentRunsModule {}
