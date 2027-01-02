import { DesignOrganizationService } from './design-organization.service';
import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ProjectsModule } from '../projects/projects.module';
import { AgentRunsModule } from '../agent-runs/agent-runs.module';
import { User } from '../users/user.entity';
import { DesignCommentsService } from './design-comments.service';
import { ProjectDesignPresentationLink } from './design-presentation-link.entity';
import { DesignPresentationLinksService } from './design-presentation-links.service';
import {
  DesignPresentationPublicController,
  presentationPublicHeaders,
} from './design-presentation-public.controller';
import { ProjectDesignPresentation } from './design-presentation.entity';
import { DesignPresentationsController } from './design-presentations.controller';
import { DesignPresentationsService } from './design-presentations.service';
import { DesignRenderService } from './design-render.service';
import { PresentationAccessGuard } from './presentation-access.guard';
import { DesignReviewController } from './design-review.controller';
import { ProjectDesignReviewSession } from './design-review-session.entity';
import { ProjectDesignReview } from './design-review.entity';
import { DesignReviewService } from './design-review.service';
import { DesignVersionsService } from './design-versions.service';
import { DesignController } from './design.controller';
import { DesignService } from './design.service';
import { ProjectDesignAsset } from './project-design-asset.entity';
import { ProjectDesignComponent } from './project-design-component.entity';
import { ProjectDesignPageComment } from './project-design-page-comment.entity';
import { ProjectDesignVersion } from './project-design-version.entity';
import { ProjectDesignPage } from './project-design-page.entity';
import { ProjectDesign } from './project-design.entity';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      ProjectDesign,
      ProjectDesignPage,
      ProjectDesignAsset,
      ProjectDesignComponent,
      ProjectDesignPageComment,
      ProjectDesignVersion,
      ProjectDesignReview,
      ProjectDesignReviewSession,
      ProjectDesignPresentation,
      ProjectDesignPresentationLink,
      User,
    ]),
    ProjectsModule,
    AgentRunsModule,
  ],
  exports: [DesignService],
  controllers: [
    DesignController,
    DesignReviewController,
    DesignPresentationsController,
    DesignPresentationPublicController,
  ],
  providers: [
    DesignService,
    DesignOrganizationService,
    DesignCommentsService,
    DesignVersionsService,
    DesignReviewService,
    DesignRenderService,
    DesignPresentationsService,
    DesignPresentationLinksService,
    PresentationAccessGuard,
  ],
})
export class DesignModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(presentationPublicHeaders).forRoutes(DesignPresentationPublicController);
  }
}
