import { ManualReview } from './manual-review';
import { verificationEnabled } from '../qa-runs/verification-enabled';
import { ProductIdeas } from '../tasks/product-ideas';
import { DesignModule } from '../design/design.module';
import { GenerationModule } from '../generation/generation.module';
import { VerificationPolicy } from './verification-policy';
import { Schedules } from './schedules';
import { Reporting } from './reporting';
import { TasksModule } from '../tasks/tasks.module';
import { Decisions } from './decisions';
import { PushModule } from '../push/push.module';
import { Events } from './events';
import { Artifacts } from './artifacts';
import { QaSetup } from './setup';
import { Module } from '@nestjs/common';
import { ProjectAccessModule } from '../projects/project-access.module';
import { QaRunsController, QaWorkerController, ReviewInboxController } from './qa-runs.controller';
import { ReviewInbox } from './review-inbox';
import { WorkflowsModule } from '../workflows/workflows.module';
import { QaPermissionsModule } from './qa-permissions.module';
import { Runner } from './runner';

@Module({
  imports: [...(verificationEnabled ? [DesignModule, GenerationModule] : []), TasksModule, PushModule, ProjectAccessModule, QaPermissionsModule, WorkflowsModule],
  controllers: [...(verificationEnabled ? [ProductIdeas, ReviewInboxController] : []), QaRunsController, QaWorkerController, ManualReview],
  providers: [...(verificationEnabled ? [ReviewInbox] : []), VerificationPolicy, Schedules, Reporting, Decisions, Runner, QaSetup, Events, Artifacts],
  exports: [Runner, QaSetup, Events],
})
export class QaRunsModule {}
