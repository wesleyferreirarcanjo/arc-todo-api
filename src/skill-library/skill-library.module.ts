import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ProjectAccessModule } from '../projects/project-access.module';
import { SkillComment } from './skill-comment.entity';
import { SkillEntry, SkillSnapshotState } from './skill-entry.entity';
import { SkillLibraryController } from './skill-library.controller';
import { SkillLibraryService } from './skill-library.service';

@Module({
  imports: [
    ProjectAccessModule,
    TypeOrmModule.forFeature([SkillEntry, SkillSnapshotState, SkillComment]),
  ],
  controllers: [SkillLibraryController],
  providers: [SkillLibraryService],
})
export class SkillLibraryModule {}
