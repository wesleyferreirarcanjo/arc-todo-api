import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DeviceControlModule } from '../device-control/device-control.module';
import { RefreshJob } from './refresh-job.entity';
import { RefreshService } from './refresh.service';
import { ProjectAccessModule } from '../projects/project-access.module';
import { SkillComment } from './skill-comment.entity';
import { SkillEntry, SkillSnapshotState } from './skill-entry.entity';
import { SkillLibraryController } from './skill-library.controller';
import { SKILL_REFRESH, SkillLibraryService } from './skill-library.service';

@Module({
  imports: [
    ProjectAccessModule,
    DeviceControlModule,
    TypeOrmModule.forFeature([SkillEntry, SkillSnapshotState, SkillComment, RefreshJob]),
  ],
  controllers: [SkillLibraryController],
  providers: [SkillLibraryService, RefreshService, { provide: SKILL_REFRESH, useExisting: RefreshService }],
})
export class SkillLibraryModule {}
