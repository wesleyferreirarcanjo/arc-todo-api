import { DesignOrganizationService } from './design-organization.service';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ProjectsModule } from '../projects/projects.module';
import { User } from '../users/user.entity';
import { DesignCommentsService } from './design-comments.service';
import { DesignRenderService } from './design-render.service';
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
      User,
    ]),
    ProjectsModule,
  ],
  controllers: [DesignController, DesignReviewController],
  providers: [
    DesignService,
    DesignOrganizationService,
    DesignCommentsService,
    DesignVersionsService,
    DesignReviewService,
    DesignRenderService,
  ],
})
export class DesignModule {}
