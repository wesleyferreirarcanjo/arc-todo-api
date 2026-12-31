import { Body, Controller, Get, Header, HttpCode, HttpStatus, MessageEvent, Param, ParseUUIDPipe, Post, Req, Sse, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import { Observable } from 'rxjs';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { ReportJobDto, TakeJobDto } from './dto/goal-job.dto';
import { GoalJobsService } from './goal-jobs.service';

interface AuthRequest extends Request {
  user: { id: string; username: string };
}

@Controller()
@UseGuards(JwtAuthGuard)
export class GoalJobsController {
  constructor(private readonly jobs: GoalJobsService) {}

  @Sse('goals/stream')
  @Header('X-Accel-Buffering', 'no')
  stream(@Req() req: AuthRequest): Observable<MessageEvent> {
    return this.jobs.stream(req.user.id);
  }

  @Post('organizations/:orgId/projects/:projectId/goals/:goalId/take')
  @HttpCode(HttpStatus.OK)
  take(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('goalId', ParseUUIDPipe) goalId: string,
    @Body() dto: TakeJobDto,
    @Req() req: AuthRequest,
  ) {
    return this.jobs.take(req.user, orgId, projectId, goalId, dto);
  }

  @Post('organizations/:orgId/projects/:projectId/goals/:goalId/report')
  @HttpCode(HttpStatus.OK)
  report(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('goalId', ParseUUIDPipe) goalId: string,
    @Body() dto: ReportJobDto,
    @Req() req: AuthRequest,
  ) {
    return this.jobs.report(req.user, orgId, projectId, goalId, dto);
  }
}
