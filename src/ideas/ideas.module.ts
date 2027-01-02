import { Module } from '@nestjs/common';
import { AgentRunsModule } from '../agent-runs/agent-runs.module';
import { GoalsModule } from '../goals/goals.module';
import { IdeasController } from './ideas.controller';
import { IdeasService } from './ideas.service';

@Module({
  // AgentRunsModule owns the goals event bus.
  imports: [AgentRunsModule, GoalsModule],
  controllers: [IdeasController],
  providers: [IdeasService],
})
export class IdeasModule {}
