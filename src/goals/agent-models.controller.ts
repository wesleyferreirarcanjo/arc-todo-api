import { Body, Controller, Get, Param, Put, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AgentModelsService } from './agent-models.service';
import { SaveAgentModelsDto } from './dto/agent-models.dto';

interface AuthRequest extends Request {
  user: { id: string; username: string };
}

@Controller()
@UseGuards(JwtAuthGuard)
export class AgentModelsController {
  constructor(private readonly models: AgentModelsService) {}

  @Get('agent-models')
  mine(@Req() req: AuthRequest) {
    return this.models.mine(req.user.id);
  }

  @Put('agent-models')
  saveMine(@Body() dto: SaveAgentModelsDto, @Req() req: AuthRequest) {
    return this.models.saveMine(req.user.id, dto);
  }

  @Get('organizations/:orgId/projects/:projectId/agent-models')
  ofProject(@Param('orgId') orgId: string, @Param('projectId') projectId: string, @Req() req: AuthRequest) {
    return this.models.ofProject(req.user.id, orgId, projectId);
  }

  @Put('organizations/:orgId/projects/:projectId/agent-models')
  saveProject(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Body() dto: SaveAgentModelsDto,
    @Req() req: AuthRequest,
  ) {
    return this.models.saveProject(req.user.id, orgId, projectId, dto);
  }
}
