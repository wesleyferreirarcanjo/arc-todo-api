import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CreateSystemDto, GoalJobDto, SaveGoalDto, SaveGoalsDto, UpdateLineDto, UpdateSystemDto } from './dto/goal.dto';
import { GoalsService } from './goals.service';

interface AuthRequest extends Request {
  user: { id: string; username: string };
}

@Controller('organizations/:orgId/projects/:projectId')
@UseGuards(JwtAuthGuard)
export class GoalsController {
  constructor(private readonly goals: GoalsService) {}

  @Post('goals')
  async save(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Body() dto: SaveGoalsDto,
    @Req() req: AuthRequest,
  ) {
    return { items: await this.goals.save(req.user.id, orgId, projectId, dto.items) };
  }

  @Get('goals/:goalId')
  findOne(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('goalId', ParseUUIDPipe) goalId: string,
    @Req() req: AuthRequest,
  ) {
    return this.goals.findOne(req.user.id, orgId, projectId, goalId);
  }

  @Patch('goals/:goalId')
  async update(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('goalId', ParseUUIDPipe) goalId: string,
    @Body() dto: SaveGoalDto,
    @Req() req: AuthRequest,
  ) {
    await this.goals.save(req.user.id, orgId, projectId, [Object.assign(dto, { id: goalId })]);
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
