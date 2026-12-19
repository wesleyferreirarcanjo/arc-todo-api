import { Events } from './events';
import { Artifacts } from './artifacts';
import { QaSetup } from './setup';
import { Module } from '@nestjs/common';
import { ProjectAccessModule } from '../projects/project-access.module';
import { QaRunsController, QaWorkerController } from './qa-runs.controller';
import { WorkflowsModule } from '../workflows/workflows.module';
import { QaPermissionsModule } from './qa-permissions.module';
import { Runner } from './runner';

@Module({
  imports: [ProjectAccessModule, QaPermissionsModule, WorkflowsModule],
  controllers: [QaRunsController, QaWorkerController],
  providers: [Runner, QaSetup, Events, Artifacts],
  exports: [Runner, QaSetup, Events],
})
export class QaRunsModule {}
