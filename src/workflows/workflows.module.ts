import { WorkflowImpact } from './impact';
import { WorkflowsController } from './workflows.controller';
import { WorkflowLibraryController } from './workflow-library.controller';
import { FlowCoverageService } from './flow-coverage.service';
import { WorkflowsService } from './workflows.service';
import { Global, Module } from '@nestjs/common';
import { ProjectAccessModule } from '../projects/project-access.module';
import { WorkflowRevisions } from './revisions';

@Global()
@Module({
  imports: [ProjectAccessModule],
  controllers: [WorkflowsController, WorkflowLibraryController],
  providers: [
    WorkflowImpact,
    WorkflowsService,
    FlowCoverageService,
    WorkflowRevisions,
    { provide: 'WorkflowRevisions', useExisting: WorkflowRevisions },
  ],
  exports: [WorkflowRevisions, 'WorkflowRevisions'],
})
export class WorkflowsModule {}
