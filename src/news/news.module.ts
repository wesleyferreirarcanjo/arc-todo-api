import { Module } from '@nestjs/common';
import { ProjectAccessModule } from '../projects/project-access.module';
import { PushModule } from '../push/push.module';
import { NewsController } from './news.controller';
import { NewsService } from './news.service';

@Module({
  imports: [ProjectAccessModule, PushModule],
  controllers: [NewsController],
  providers: [NewsService],
})
export class NewsModule {}
