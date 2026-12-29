import { DesignAuditService } from './design-audit.service';
import { ProductModule } from '../product/product.module';
import { GenerationAssetsService } from './assets.service';
import { Module } from '@nestjs/common';
import { ProjectAccessModule } from '../projects/project-access.module';
import { GenerationController } from './generation.controller';
import { GenerationService } from './generation.service';

@Module({
  imports: [ProjectAccessModule, ProductModule],
  controllers: [GenerationController],
  providers: [GenerationService, GenerationAssetsService, DesignAuditService],
  exports: [GenerationService, GenerationAssetsService, DesignAuditService],
})
export class GenerationModule {}
