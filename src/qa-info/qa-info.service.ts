import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { appError } from '../errors/app-errors';
import { ProjectsService } from '../projects/projects.service';
import { UpdateProjectQaInfoDto } from './dto/update-project-qa-info.dto';
import { ProjectQaProfile } from './project-qa-profile.entity';
import {
  emptyQaProfile,
  normalizeQaProfile,
  withEnvironmentKind,
  type EmptyQaProfile,
} from './qa-info.util';
import { TestLoginsService, type TestLoginSummary } from './test-logins.service';

@Injectable()
export class QaInfoService {
  constructor(
    @InjectRepository(ProjectQaProfile)
    private readonly profileRepository: Repository<ProjectQaProfile>,
    private readonly projectsService: ProjectsService,
    private readonly testLogins: TestLoginsService,
  ) {}

  async get(
    userId: string,
    orgId: string,
    projectId: string,
  ): Promise<(ProjectQaProfile | EmptyQaProfile) & { logins: TestLoginSummary[] }> {
    await this.projectsService.findOne(userId, orgId, projectId);
    const profile = await this.profileRepository.findOne({
      where: { projectId },
    });
    return this.withLogins(profile ?? emptyQaProfile(projectId), projectId);
  }

  private async withLogins<T extends ProjectQaProfile | EmptyQaProfile>(
    profile: T,
    projectId: string,
  ) {
    return {
      ...profile,
      environments: withEnvironmentKind(profile.environments),
      logins: await this.testLogins.list(projectId),
    };
  }

  async upsert(
    userId: string,
    orgId: string,
    projectId: string,
    dto: UpdateProjectQaInfoDto,
  ): Promise<ProjectQaProfile & { logins: TestLoginSummary[] }> {
    await this.projectsService.findOne(userId, orgId, projectId);

    const existing = await this.profileRepository.findOne({
      where: { projectId },
    });
    const normalized = normalizeQaProfile(
      {
        environments: dto.environments ?? existing?.environments ?? [],
        users: dto.users ?? existing?.users ?? [],
        fakes: dto.fakes ?? existing?.fakes ?? [],
        notes: dto.notes !== undefined ? dto.notes : (existing?.notes ?? null),
      },
      existing?.environments ?? [],
    );
    if (!normalized.ok) {
      throw appError(normalized.error);
    }

    const profile =
      existing ?? this.profileRepository.create({ projectId });
    Object.assign(profile, normalized.value, {
      updatedById: userId,
      liveErrors: dto.liveErrors ?? existing?.liveErrors ?? false,
    });
    const saved = await this.profileRepository.save(profile);
    // Turned on again later, the reading starts fresh instead of importing old errors.
    if (!saved.liveErrors) await this.profileRepository.update({ projectId }, { liveErrorsReadTo: null });
    await this.testLogins.dropLive(projectId, saved.environments);
    return this.withLogins(saved, projectId);
  }
}
