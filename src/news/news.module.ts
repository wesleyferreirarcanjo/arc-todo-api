import { Module } from '@nestjs/common';
import { ProjectAccessModule } from '../projects/project-access.module';
import { NewsController } from './news.controller';
import { NewsService } from './news.service';

@Module({
  imports: [ProjectAccessModule],
  controllers: [NewsController],
  providers: [NewsService],
})
export class NewsModule {}
