import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { isUUID } from 'class-validator';
import { In, Repository } from 'typeorm';
import { appError } from '../errors/app-errors';
import { ProjectsService } from '../projects/projects.service';
import { UserActivityAction } from '../user-activity/user-activity-action.enum';
import { UserActivityService } from '../user-activity/user-activity.service';
import { ReadTestLoginDto, SaveTestLoginDto } from './dto/test-login.dto';
import { ProjectQaProfile } from './project-qa-profile.entity';
import type { QaEnvironment } from './qa-info.util';
import { TestLogin } from './test-login.entity';
import { decryptLogin, encryptLogin } from './test-login.util';

/** What lists may show. Never add the cipher columns or a password here. */
export type TestLoginSummary = {
  id: string;
  environment: string;
  label: string;
  username: string;
  hasPassword: true;
};

function summary(row: TestLogin): TestLoginSummary {
  const { id, environment, label, username } = row;
  return { id, environment, label, username, hasPassword: true };
}

@Injectable()
export class TestLoginsService {
  constructor(
    @InjectRepository(TestLogin)
    private readonly logins: Repository<TestLogin>,
    @InjectRepository(ProjectQaProfile)
    private readonly profiles: Repository<ProjectQaProfile>,
    private readonly projectsService: ProjectsService,
    private readonly userActivity: UserActivityService,
  ) {}

  async list(projectId: string): Promise<TestLoginSummary[]> {
    const rows = await this.logins.find({
      select: { id: true, environment: true, label: true, username: true },
      where: { projectId },
      order: { environment: 'ASC', label: 'ASC' },
    });
    return rows.map(summary);
  }

  /** An address marked live never holds a password. */
  async dropLive(
    projectId: string,
    environments: QaEnvironment[],
  ): Promise<void> {
    const live = environments
      .filter((item) => item.kind !== 'test')
      .map((item) => item.name);
    if (live.length) {
      await this.logins.delete({ projectId, environment: In(live) });
    }
  }

  /** The address of a test environment. Any live item with the same name wins. */
  private async testUrl(projectId: string, name: string): Promise<string> {
    const profile = await this.profiles.findOne({ where: { projectId } });
    const named = (profile?.environments ?? []).filter(
      (item) => item.name === name,
    );
    if (!named.length || named.some((item) => item.kind !== 'test')) {
      throw appError('QA_LOGIN_NOT_TEST');
    }
    return named[0].url;
  }

  async save(
    userId: string,
    orgId: string,
    projectId: string,
    dto: SaveTestLoginDto,
  ): Promise<TestLoginSummary> {
    await this.projectsService.findOne(userId, orgId, projectId);
    const environment = dto.environment.trim();
    const label = dto.label.trim();
    const username = dto.username.trim();
    if (!label || !username) {
      throw appError('QA_LOGIN_INVALID');
    }
    await this.testUrl(projectId, environment);

    const existing = await this.logins.findOne({
      where: { projectId, environment, label },
    });
    if (!existing && !dto.password) {
      throw appError('QA_LOGIN_INVALID');
    }
    const row =
      existing ?? this.logins.create({ projectId, environment, label });
    Object.assign(
      row,
      { username, updatedById: userId },
      dto.password
        ? encryptLogin(dto.password, process.env.TEST_LOGIN_KEY)
        : {},
    );
    return summary(await this.logins.save(row));
  }

  private async findLogin(projectId: string, id: string): Promise<TestLogin> {
    const row = isUUID(id)
      ? await this.logins.findOne({ where: { id, projectId } })
      : null;
    if (!row) {
      throw appError('QA_LOGIN_NOT_FOUND');
    }
    return row;
  }

  async remove(
    userId: string,
    orgId: string,
    projectId: string,
    id: string,
  ): Promise<void> {
    await this.projectsService.findOne(userId, orgId, projectId);
    await this.logins.remove(await this.findLogin(projectId, id));
  }

  async read(
    userId: string,
    orgId: string,
    projectId: string,
    id: string,
    reason: ReadTestLoginDto['reason'],
  ): Promise<{ username: string; password: string; url: string }> {
    await this.projectsService.findOne(userId, orgId, projectId);
    const row = await this.findLogin(projectId, id);
    const url = await this.testUrl(projectId, row.environment);
    const password = decryptLogin(row, process.env.TEST_LOGIN_KEY);
    // Written and awaited first: no password leaves without its activity row.
    await this.userActivity.persist({
      organizationId: orgId,
      actorUserId: userId,
      action: UserActivityAction.TEST_LOGIN_READ,
      entityType: 'test_login',
      entityId: row.id,
      summary:
        `Read test login "${row.label}" (${row.environment}): ` +
        reason.split(password).join('[removed]'),
      metadata: { projectId, environment: row.environment, label: row.label },
    });
    return { username: row.username, password, url };
  }
}
