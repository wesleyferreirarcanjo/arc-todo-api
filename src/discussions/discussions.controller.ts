import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { appError } from '../errors/app-errors';
import { DiscussionsService } from './discussions.service';
import { CreateDiscussionDto, UpdateDiscussionDto } from './dto/discussion.dto';

interface AuthRequest extends Request {
  user: { id: string; username: string };
}

const discussionId = new ParseUUIDPipe({ exceptionFactory: () => appError('DISC_NOT_FOUND') });

@Controller()
@UseGuards(JwtAuthGuard)
export class DiscussionsController {
  constructor(private readonly discussions: DiscussionsService) {}

  @Get('discussions/:id')
  findById(@Param('id', discussionId) id: string, @Req() req: AuthRequest) {
    return this.discussions.findById(req.user.id, id);
  }

  @Get('organizations/:orgId/projects/:projectId/discussions')
  findAll(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Req() req: AuthRequest,
  ) {
    return this.discussions.findAll(req.user.id, orgId, projectId);
  }

  @Post('organizations/:orgId/projects/:projectId/discussions')
  create(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Body() dto: CreateDiscussionDto,
    @Req() req: AuthRequest,
  ) {
    return this.discussions.create(req.user.id, orgId, projectId, dto);
  }

  @Get('organizations/:orgId/projects/:projectId/discussions/:id')
  findOne(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('id', discussionId) id: string,
    @Req() req: AuthRequest,
  ) {
    return this.discussions.findOne(req.user.id, orgId, projectId, id);
  }

  @Put('organizations/:orgId/projects/:projectId/discussions/:id')
  update(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('id', discussionId) id: string,
    @Body() dto: UpdateDiscussionDto,
    @Req() req: AuthRequest,
  ) {
    return this.discussions.update(req.user.id, orgId, projectId, id, dto);
  }

  @Patch('organizations/:orgId/projects/:projectId/discussions/:id/answers')
  answer(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('id', discussionId) id: string,
    @Body() patch: Record<string, unknown>,
    @Req() req: AuthRequest,
  ) {
    return this.discussions.answer(req.user.id, orgId, projectId, id, patch);
  }
}
