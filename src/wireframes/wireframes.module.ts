import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AgentRunsModule } from '../agent-runs/agent-runs.module';
import { ProjectsModule } from '../projects/projects.module';
import { ProjectWireframe } from './project-wireframe.entity';
import { WireframesController } from './wireframes.controller';
import { WireframesService } from './wireframes.service';

@Module({
  imports: [TypeOrmModule.forFeature([ProjectWireframe]), ProjectsModule, AgentRunsModule],
  controllers: [WireframesController],
  providers: [WireframesService],
  exports: [WireframesService],
})
export class WireframesModule {}
