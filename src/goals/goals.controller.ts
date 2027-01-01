import { Body, Controller, Delete, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CreateSystemDto, GoalJobDto, SaveGoalsDto, SwitchGoalsDto, UpdateGoalDto, UpdateLineDto, UpdateSystemDto } from './dto/goal.dto';
import { GoalsService } from './goals.service';
import { GoalImportService } from './import/goal-import.service';
import { isMcpRequest } from './need.util';
import { NeedsService } from './needs.service';

interface AuthRequest extends Request {
  user: { id: string; username: string };
}

@Controller('organizations/:orgId/projects/:projectId')
@UseGuards(JwtAuthGuard)
export class GoalsController {
  constructor(
    private readonly goals: GoalsService,
    private readonly needs: NeedsService,
    private readonly imports: GoalImportService,
  ) {}

  /** Admin only; the import service checks it. */
  @Get('goals/switch')
  switchState(@Param('orgId') orgId: string, @Param('projectId') projectId: string, @Req() req: AuthRequest) {
    return this.imports.switchState(req.user.id, orgId, projectId);
  }

  @Post('goals/switch')
  @HttpCode(HttpStatus.OK)
  switch(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Body() dto: SwitchGoalsDto,
    @Req() req: AuthRequest,
  ) {
    return dto.on
      ? this.imports.switchOn(req.user.id, orgId, projectId)
      : this.imports.switchOff(req.user.id, orgId, projectId);
  }

  @Post('goals')
  async save(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Body() dto: SaveGoalsDto,
    @Req() req: AuthRequest,
  ) {
    if (dto.items.some((item) => item.id)) await this.goals.assertOnGoals(req.user.id, orgId, projectId);
    return { items: await this.goals.save(req.user.id, orgId, projectId, dto.items) };
  }

  @Get('goals/:goalId')
  async findOne(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('goalId', ParseUUIDPipe) goalId: string,
    @Req() req: AuthRequest,
    @Headers() headers: Record<string, string>,
  ) {
    const goal = await this.goals.findOne(req.user.id, orgId, projectId, goalId);
    if (isMcpRequest(headers)) await this.needs.markRead(goal);
    return goal;
  }

  @Patch('goals/:goalId')
  async update(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('goalId', ParseUUIDPipe) goalId: string,
    @Body() dto: UpdateGoalDto,
    @Req() req: AuthRequest,
  ) {
    await this.goals.assertOnGoals(req.user.id, orgId, projectId);
    const { stopped, ...fields } = dto;
    await this.goals.save(req.user.id, orgId, projectId, [{ ...fields, id: goalId }]);
    if (stopped === false) await this.goals.carryOn(req.user.id, orgId, projectId, goalId);
    return this.goals.findOne(req.user.id, orgId, projectId, goalId);
  }

  @Post('goals/:goalId/jobs')
  async addJob(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('goalId', ParseUUIDPipe) goalId: string,
    @Body() job: GoalJobDto,
    @Req() req: AuthRequest,
  ) {
    await this.goals.assertOnGoals(req.user.id, orgId, projectId);
    await this.goals.save(req.user.id, orgId, projectId, [{ id: goalId, jobs: [job] }]);
    return this.goals.findOne(req.user.id, orgId, projectId, goalId);
  }

  @Patch('goals/:goalId/lines/:lineId')
  updateLine(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('goalId', ParseUUIDPipe) goalId: string,
    @Param('lineId', ParseUUIDPipe) lineId: string,
    @Body() dto: UpdateLineDto,
    @Req() req: AuthRequest,
  ) {
    return this.goals.updateLine(req.user, orgId, projectId, goalId, lineId, dto);
  }

  @Delete('goals/:goalId/lines/:lineId')
  @HttpCode(HttpStatus.NO_CONTENT)
  removeLine(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('goalId', ParseUUIDPipe) goalId: string,
    @Param('lineId', ParseUUIDPipe) lineId: string,
    @Req() req: AuthRequest,
  ) {
    return this.goals.removeLine(req.user.id, orgId, projectId, goalId, lineId);
  }

  @Get('systems')
  listSystems(@Param('orgId') orgId: string, @Param('projectId') projectId: string, @Req() req: AuthRequest) {
    return this.goals.listSystems(req.user.id, orgId, projectId);
  }

  @Post('systems')
  createSystem(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Body() dto: CreateSystemDto,
    @Req() req: AuthRequest,
  ) {
    return this.goals.createSystem(req.user.id, orgId, projectId, dto);
  }

  @Patch('systems/:systemId')
  updateSystem(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('systemId', ParseUUIDPipe) systemId: string,
    @Body() dto: UpdateSystemDto,
    @Req() req: AuthRequest,
  ) {
    return this.goals.updateSystem(req.user.id, orgId, projectId, systemId, dto);
  }

  @Delete('systems/:systemId')
  deleteSystem(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('systemId', ParseUUIDPipe) systemId: string,
    @Req() req: AuthRequest,
  ) {
    return this.goals.deleteSystem(req.user.id, orgId, projectId, systemId);
  }
}
