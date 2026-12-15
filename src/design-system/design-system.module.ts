import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ProjectsModule } from '../projects/projects.module';
import { Task } from '../tasks/task.entity';
import { DesignSystemController } from './design-system.controller';
import { DesignSystemService } from './design-system.service';
import { ProjectDesignBoardRevision } from './project-design-board-revision.entity';
import { ProjectDesignBoard } from './project-design-board.entity';
import { ProjectDesignComment } from './project-design-comment.entity';
import { ProjectDesignSystem } from './project-design-system.entity';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      ProjectDesignSystem,
      ProjectDesignBoard,
      ProjectDesignBoardRevision,
      ProjectDesignComment,
      Task,
    ]),
    ProjectsModule,
  ],
  controllers: [DesignSystemController],
  providers: [DesignSystemService],
})
export class DesignSystemModule {}
