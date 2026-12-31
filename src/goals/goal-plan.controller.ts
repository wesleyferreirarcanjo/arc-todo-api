import { Controller, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PersonOnlyGuard } from './needs.controller';
import { NeedsService } from './needs.service';

interface AuthRequest extends Request {
  user: { id: string; username: string };
}

/** The plan page of one system (#arc-1335). Each answer of "Take all" is undone on the need's own route. */
@Controller('organizations/:orgId/projects/:projectId/systems/:systemId')
@UseGuards(JwtAuthGuard)
export class GoalPlanController {
  constructor(private readonly needs: NeedsService) {}

  @Post('answer-all')
  @HttpCode(HttpStatus.OK)
  @UseGuards(PersonOnlyGuard)
  async answerAll(
    @Param('projectId') projectId: string,
    @Param('systemId', ParseUUIDPipe) systemId: string,
    @Req() req: AuthRequest,
  ) {
    return { needIds: await this.needs.answerAll(req.user.id, projectId, systemId) };
  }

  @Post('plan-text')
  @HttpCode(HttpStatus.OK)
  async planText(
    @Param('projectId') projectId: string,
    @Param('systemId', ParseUUIDPipe) systemId: string,
    @Req() req: AuthRequest,
  ) {
    return { text: await this.needs.planText(req.user.id, projectId, systemId) };
  }
}
