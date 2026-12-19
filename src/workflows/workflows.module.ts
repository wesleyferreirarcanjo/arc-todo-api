import { WorkflowsController } from './workflows.controller';
import { WorkflowsService } from './workflows.service';
import { Global, Module } from '@nestjs/common';
import { ProjectAccessModule } from '../projects/project-access.module';
import { WorkflowRevisions } from './revisions';

@Global()
@Module({
  imports: [ProjectAccessModule],
  controllers: [WorkflowsController],
  providers: [
    WorkflowsService,
    WorkflowRevisions,
    { provide: 'WorkflowRevisions', useExisting: WorkflowRevisions },
  ],
  exports: [WorkflowRevisions, 'WorkflowRevisions'],
})
export class WorkflowsModule {}
