import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CreateBatchDto, StartGoalsDto, TakeBatchDto } from './dto/goal-batch.dto';
import { GoalBatchesService } from './goal-batches.service';

interface AuthRequest extends Request {
  user: { id: string; username: string };
}

@Controller()
@UseGuards(JwtAuthGuard)
export class GoalBatchesController {
  constructor(private readonly batches: GoalBatchesService) {}

  @Post('organizations/:orgId/projects/:projectId/goals/batches')
  create(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Body() dto: CreateBatchDto,
    @Req() req: AuthRequest,
  ) {
    return this.batches.create(req.user.id, orgId, projectId, dto);
  }

  @Get('organizations/:orgId/projects/:projectId/goals/batches/:batchId')
  findOne(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('batchId', ParseUUIDPipe) batchId: string,
    @Req() req: AuthRequest,
  ) {
    return this.batches.findOne(req.user.id, orgId, projectId, batchId);
  }

  /** Global: the pasted text names only the batch. */
  @Post('goals/batches/:batchId/take')
  @HttpCode(HttpStatus.OK)
  take(@Param('batchId', ParseUUIDPipe) batchId: string, @Body() dto: TakeBatchDto, @Req() req: AuthRequest) {
    return this.batches.take(req.user, batchId, dto);
  }

  @Post('organizations/:orgId/projects/:projectId/goals/start')
  @HttpCode(HttpStatus.OK)
  start(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Body() dto: StartGoalsDto,
    @Req() req: AuthRequest,
  ) {
    return this.batches.start(req.user, orgId, projectId, dto);
  }
}
