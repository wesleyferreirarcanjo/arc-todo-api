import { MetricsModule } from '../metrics/metrics.module';
import { ObserverModule } from '../observer/observer.module';
import { FleetService } from './fleet';
import { Module } from '@nestjs/common';
import { ProjectAccessModule } from '../projects/project-access.module';
import { CloudController } from './cloud.controller';
import { CloudService } from './cloud.service';

@Module({
  imports: [ProjectAccessModule, MetricsModule, ObserverModule],
  controllers: [CloudController],
  providers: [CloudService, FleetService],
  exports: [CloudService],
})
export class CloudModule {}
