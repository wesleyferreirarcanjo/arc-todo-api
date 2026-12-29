import { Module } from '@nestjs/common';
import { ProjectAccessModule } from '../projects/project-access.module';
import { GenerationController } from './generation.controller';
import { GenerationService } from './generation.service';

@Module({
  imports: [ProjectAccessModule],
  controllers: [GenerationController],
  providers: [GenerationService],
  exports: [GenerationService],
})
export class GenerationModule {}
