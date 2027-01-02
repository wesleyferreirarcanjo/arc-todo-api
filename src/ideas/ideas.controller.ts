import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { appError } from '../errors/app-errors';
import { isPersonRequest } from '../goals/need.util';
import { CreateIdeaDto, IdeaTurnDto, UpdateIdeaDto } from './dto/idea.dto';
import { IdeasService, Writer } from './ideas.service';

interface AuthRequest extends Request {
  user: { id: string; username: string };
}

const ideaId = new ParseUUIDPipe({ exceptionFactory: () => appError('IDEA_NOT_FOUND') });
const writer = (req: AuthRequest): Writer => ({ ...req.user, person: isPersonRequest(req.headers) });
const BASE = 'organizations/:orgId/projects/:projectId/ideas';

@Controller()
@UseGuards(JwtAuthGuard)
export class IdeasController {
  constructor(private readonly ideas: IdeasService) {}

  @Get('ideas')
  findEverywhere(@Query('project') project: string | undefined, @Req() req: AuthRequest) {
    return this.ideas.findEverywhere(req.user.id, project);
  }

  @Get('ideas/:id')
  findById(@Param('id', ideaId) id: string, @Req() req: AuthRequest) {
    return this.ideas.findById(req.user.id, id);
  }

  @Get(BASE)
  findAll(@Param('orgId') orgId: string, @Param('projectId') projectId: string, @Req() req: AuthRequest) {
    return this.ideas.findAll(req.user.id, orgId, projectId);
  }

  @Post(BASE)
  create(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Body() dto: CreateIdeaDto,
    @Req() req: AuthRequest,
  ) {
    return this.ideas.create(writer(req), orgId, projectId, dto);
  }

  @Get(`${BASE}/:id`)
  findOne(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('id', ideaId) id: string,
    @Req() req: AuthRequest,
  ) {
    return this.ideas.findOne(req.user.id, orgId, projectId, id);
  }

  @Patch(`${BASE}/:id`)
  update(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('id', ideaId) id: string,
    @Body() dto: UpdateIdeaDto,
    @Req() req: AuthRequest,
  ) {
    return this.ideas.update(writer(req), orgId, projectId, id, dto);
  }

  @Post(`${BASE}/:id/turns`)
  turn(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('id', ideaId) id: string,
    @Body() dto: IdeaTurnDto,
    @Req() req: AuthRequest,
  ) {
    return this.ideas.turn(writer(req), orgId, projectId, id, dto);
  }
}
