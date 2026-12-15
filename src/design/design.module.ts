import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ProjectsModule } from '../projects/projects.module';
import { User } from '../users/user.entity';
import { DesignController } from './design.controller';
import { DesignService } from './design.service';
import { ProjectDesignAsset } from './project-design-asset.entity';
import { ProjectDesignComponent } from './project-design-component.entity';
import { ProjectDesignPage } from './project-design-page.entity';
import { ProjectDesign } from './project-design.entity';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      ProjectDesign,
      ProjectDesignPage,
      ProjectDesignAsset,
      ProjectDesignComponent,
      User,
    ]),
    ProjectsModule,
  ],
  controllers: [DesignController],
  providers: [DesignService],
})
export class DesignModule {}
