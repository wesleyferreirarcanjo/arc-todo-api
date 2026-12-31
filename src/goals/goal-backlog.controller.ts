import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { BacklogService } from './backlog.service';
import { BulkGoalsDto, SortBacklogDto } from './dto/backlog.dto';

interface AuthRequest extends Request {
  user: { id: string; username: string };
}

/** Registered before GoalsController, so that "goals/tips" is not read as a goal id. */
@Controller('organizations/:orgId/projects/:projectId/goals')
@UseGuards(JwtAuthGuard)
export class GoalBacklogController {
  constructor(private readonly backlog: BacklogService) {}

  @Post('bulk')
  bulk(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Body() dto: BulkGoalsDto,
    @Req() req: AuthRequest,
  ) {
    return this.backlog.bulk(req.user.id, orgId, projectId, dto);
  }

  @Get('tips')
  tips(@Param('orgId') orgId: string, @Param('projectId') projectId: string, @Req() req: AuthRequest) {
    return this.backlog.listTips(req.user.id, orgId, projectId);
  }

  @Post('tips/:tipId/accept')
  accept(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('tipId', ParseUUIDPipe) tipId: string,
    @Req() req: AuthRequest,
  ) {
    return this.backlog.acceptTip(req.user.id, orgId, projectId, tipId);
  }

  @Post('tips/:tipId/leave')
  leave(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('tipId', ParseUUIDPipe) tipId: string,
    @Req() req: AuthRequest,
  ) {
    return this.backlog.leaveTip(req.user.id, orgId, projectId, tipId);
  }

  @Post('sort')
  sort(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Body() dto: SortBacklogDto,
    @Req() req: AuthRequest,
  ) {
    return this.backlog.sort(req.user.id, orgId, projectId, dto);
  }

  @Post('sort-text')
  sortText(@Param('orgId') orgId: string, @Param('projectId') projectId: string, @Req() req: AuthRequest) {
    return this.backlog.sortText(req.user.id, orgId, projectId);
  }
}
