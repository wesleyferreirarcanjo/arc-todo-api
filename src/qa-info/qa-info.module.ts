import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ProjectsModule } from '../projects/projects.module';
import { UserActivityModule } from '../user-activity/user-activity.module';
import { ProjectQaProfile } from './project-qa-profile.entity';
import { QaInfoController } from './qa-info.controller';
import { QaInfoService } from './qa-info.service';
import { TestLogin } from './test-login.entity';
import { TestLoginsService } from './test-logins.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([ProjectQaProfile, TestLogin]),
    ProjectsModule,
    UserActivityModule,
  ],
  controllers: [QaInfoController],
  providers: [QaInfoService, TestLoginsService],
  exports: [QaInfoService],
})
export class QaInfoModule {}
