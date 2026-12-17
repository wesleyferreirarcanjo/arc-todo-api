import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { ensureUniqueSlug, slugify } from '../common/utils/slug.util';
import { appError } from '../errors/app-errors';
import { ProjectAccessService } from '../projects/project-access.service';
import { CreateOrganizationDto } from './dto/create-organization.dto';
import { UpdateOrganizationDto } from './dto/update-organization.dto';
import { purgeProjectObjects } from '../projects/project-storage-purge';
import { MinioStorageService } from '../storage/minio-storage.service';
import { Organization } from './organization.entity';

const DEFAULT_ORGANIZATION_COLOR = '#737373';

@Injectable()
export class OrganizationsService {
  constructor(
    @InjectRepository(Organization)
    private readonly organizationsRepository: Repository<Organization>,
    private readonly projectAccessService: ProjectAccessService,
    private readonly dataSource: DataSource,
    private readonly storageService: MinioStorageService,
  ) {}

  async findForUser(userId: string): Promise<Organization[]> {
    return this.projectAccessService.listAccessibleOrganizations(userId);
  }

  async create(userId: string, dto: CreateOrganizationDto): Promise<Organization> {
    await this.projectAccessService.assertAdmin(userId);

    const baseSlug = slugify(dto.slug ?? dto.name);
    const slug = await ensureUniqueSlug(baseSlug, async (candidate) => {
      const existing = await this.organizationsRepository.findOne({
        where: { slug: candidate },
      });
      return existing !== null;
    });

    const organization = this.organizationsRepository.create({
      name: dto.name,
      slug,
      color: dto.color ?? DEFAULT_ORGANIZATION_COLOR,
    });

    return this.organizationsRepository.save(organization);
  }

  async findOneForMember(userId: string, orgId: string): Promise<Organization> {
    await this.projectAccessService.assertOrgAccess(userId, orgId);
    const organization = await this.organizationsRepository.findOne({
      where: { id: orgId },
    });
    if (!organization) {
      throw appError('ORG_NOT_FOUND');
    }
    return organization;
  }

  async update(
    userId: string,
    orgId: string,
    dto: UpdateOrganizationDto,
  ): Promise<Organization> {
    await this.projectAccessService.assertAdmin(userId);
    const organization = await this.findOneForMember(userId, orgId);

    if (dto.name !== undefined) {
      organization.name = dto.name;
    }

    if (dto.slug !== undefined) {
      const existing = await this.organizationsRepository.findOne({
        where: { slug: dto.slug },
      });
      if (existing && existing.id !== orgId) {
        throw appError('ORG_SLUG_TAKEN');
      }
      organization.slug = dto.slug;
    }

    if (dto.color !== undefined) {
      organization.color = dto.color;
    }

    return this.organizationsRepository.save(organization);
  }

  async remove(userId: string, orgId: string): Promise<void> {
    await this.projectAccessService.assertAdmin(userId);
    const organization = await this.findOneForMember(userId, orgId);
    const projects: Array<{ id: string }> = await this.dataSource.query(
      'SELECT id FROM projects WHERE organization_id = $1',
      [organization.id],
    );
    for (const project of projects) {
      await purgeProjectObjects(this.dataSource.manager, this.storageService, project.id);
    }
    await this.organizationsRepository.remove(organization);
  }

  async assertOrgAccess(userId: string, orgId: string): Promise<void> {
    await this.projectAccessService.assertOrgAccess(userId, orgId);
  }

  /** @deprecated Organization membership is no longer used for access control */
  async assertMember(userId: string, orgId: string): Promise<void> {
    await this.assertOrgAccess(userId, orgId);
  }
}
