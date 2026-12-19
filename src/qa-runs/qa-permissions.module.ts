import { Global, Injectable, Module, NotFoundException } from '@nestjs/common';
import { InjectRepository, TypeOrmModule } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ProjectAccessModule } from '../projects/project-access.module';
import { ProjectAccessService } from '../projects/project-access.service';
import { QaCredentials } from './credentials';
import { QaEnvironment } from './environment.entity';
import { QaPolicy } from './policy';

@Injectable()
export class QaEnvironments {
  constructor(
    @InjectRepository(QaEnvironment)
    private readonly environments: Repository<QaEnvironment>,
    private readonly access: ProjectAccessService,
  ) {}
  async resolve(projectId: string, userId: string, environmentRef: string) {
    if (!projectId || !userId || !environmentRef) throw new NotFoundException();
    await this.access.assertProjectAccess(userId, projectId);
    const environment = await this.environments.findOneBy({
      id: environmentRef,
      projectId,
    });
    if (!environment) throw new NotFoundException();
    return environment;
  }
}

@Global()
@Module({
  imports: [ProjectAccessModule, TypeOrmModule.forFeature([QaEnvironment])],
  providers: [
    QaEnvironments,
    QaCredentials,
    QaPolicy,
    { provide: 'QaEnvironments', useExisting: QaEnvironments },
    { provide: 'QaCredentials', useExisting: QaCredentials },
    { provide: 'QaPolicy', useExisting: QaPolicy },
  ],
  exports: [
    QaEnvironments,
    QaCredentials,
    QaPolicy,
    'QaEnvironments',
    'QaCredentials',
    'QaPolicy',
  ],
})
export class QaPermissionsModule {}
