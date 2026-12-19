import { Global, Module } from '@nestjs/common';
import { ProjectAccessModule } from '../projects/project-access.module';
import { WorkflowRevisions } from './revisions';

@Global()
@Module({
  imports: [ProjectAccessModule],
  providers: [
    WorkflowRevisions,
    { provide: 'WorkflowRevisions', useExisting: WorkflowRevisions },
  ],
  exports: [WorkflowRevisions, 'WorkflowRevisions'],
})
export class WorkflowsModule {}
