import { TasksModule } from '../tasks/tasks.module';
import { DesignReviewService } from './design-review.service';
import { DesignAuditService } from './design-audit.service';
import { TutorialsService } from './tutorials.service';
import { TutorialsController } from './tutorials.controller';
import { ProductModule } from '../product/product.module';
import { DocumentationController } from './documentation.controller';
import { DocumentationService } from './documentation.service';
import { GenerationAssetsService } from './assets.service';
import { Module } from '@nestjs/common';
import { ProjectAccessModule } from '../projects/project-access.module';
import { GenerationController } from './generation.controller';
import { GenerationService } from './generation.service';

@Module({
  imports: [TasksModule, ProjectAccessModule, ProductModule],
  controllers: [GenerationController, DocumentationController, TutorialsController],
  providers: [DesignReviewService, GenerationService, GenerationAssetsService, DocumentationService, TutorialsService, DesignAuditService],
  exports: [GenerationService, GenerationAssetsService, DesignAuditService],
})
export class GenerationModule {}
