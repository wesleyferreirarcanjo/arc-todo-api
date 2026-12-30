import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { assistedEnabled } from './assisted-project';
import type { Project } from './project.entity';
import { CreateProjectDto } from './dto/create-project.dto';
import { UpdateProjectDto } from './dto/update-project.dto';
import { ProjectsService } from './projects.service';

interface AuthRequest extends Request {
  user: { id: string; username: string };
}

function projectResponse(project: Project) {
  return { ...project, assistedEnabled: assistedEnabled(project),
    ...(project.id === process.env.ARC_REVIEW_PROJECT_ID && { inboxWorkflow: true }) };
}

@Controller('organizations/:orgId/projects')
@UseGuards(JwtAuthGuard)
export class ProjectsController {
  constructor(private readonly projectsService: ProjectsService) {}

  @Get()
  async findAll(@Param('orgId') orgId: string, @Req() req: AuthRequest) {
    return (await this.projectsService.findAll(req.user.id, orgId)).map(projectResponse);
  }

  @Post()
  async create(
    @Param('orgId') orgId: string,
    @Body() dto: CreateProjectDto,
    @Req() req: AuthRequest,
  ) {
    return projectResponse(await this.projectsService.create(req.user.id, orgId, dto));
  }

  @Get(':projectId/assignable-users')
  listAssignableUsers(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Req() req: AuthRequest,
  ) {
    return this.projectsService.listAssignableUsers(req.user.id, orgId, projectId);
  }

  @Get(':projectId')
  async findOne(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Req() req: AuthRequest,
  ) {
    return projectResponse(await this.projectsService.findOne(req.user.id, orgId, projectId));
  }

  @Patch(':projectId')
  async update(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Body() dto: UpdateProjectDto,
    @Req() req: AuthRequest,
  ) {
    return projectResponse(await this.projectsService.update(req.user.id, orgId, projectId, dto));
  }

  @Delete(':projectId')
  remove(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Req() req: AuthRequest,
  ) {
    return this.projectsService.remove(req.user.id, orgId, projectId);
  }
}
