import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AddGoalLinkDto, GoalLinkQueryDto, GoalsOfQueryDto } from './dto/goal-link.dto';
import { GoalLinksService } from './goal-links.service';

interface AuthRequest extends Request {
  user: { id: string; username: string };
}

@Controller('organizations/:orgId/projects/:projectId')
@UseGuards(JwtAuthGuard)
export class GoalLinksController {
  constructor(private readonly links: GoalLinksService) {}

  @Post('goals/:goalId/links')
  add(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('goalId', ParseUUIDPipe) goalId: string,
    @Body() dto: AddGoalLinkDto,
    @Req() req: AuthRequest,
  ) {
    return this.links.add(req.user.id, orgId, projectId, goalId, dto.kind, dto.refId, dto.label);
  }

  @Delete('goals/:goalId/links')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('goalId', ParseUUIDPipe) goalId: string,
    @Query() query: GoalLinkQueryDto,
    @Req() req: AuthRequest,
  ) {
    return this.links.remove(req.user.id, orgId, projectId, goalId, query.kind, query.ref_id);
  }

  @Get('links')
  goalsOf(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Query() query: GoalsOfQueryDto,
    @Req() req: AuthRequest,
  ) {
    return this.links.goalsOf(req.user.id, orgId, projectId, query.kind, query.ref_id);
  }
}
