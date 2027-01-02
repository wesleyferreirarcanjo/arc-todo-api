import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  MessageEvent,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Sse,
  UseGuards,
} from '@nestjs/common';
import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import { Request } from 'express';
import { Observable, from, mergeMap } from 'rxjs';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AgentRunsEventsService } from './agent-runs-events.service';
import { AgentRunsService } from './agent-runs.service';
import { AGENT_RUN_TEXT_MAX, type AgentRunMessageKind, type AgentSignalKind } from './agent-runs.util';

interface AuthRequest extends Request {
  user: { id: string; username: string };
}

export class AgentHeartbeatDto {
  @IsString() @MinLength(1) @MaxLength(200) mcp_session_id: string;
  @IsString() @MinLength(1) @MaxLength(120) agent_name: string;
  @IsString() @MinLength(1) @MaxLength(120) tool: string;
  @IsOptional() @IsString() @MaxLength(200) organization_id?: string;
  @IsOptional() @IsString() @MaxLength(200) project?: string;
  @IsOptional() @IsString() @MaxLength(200) task_id?: string;
  @IsOptional() @IsString() @MaxLength(200) page_id?: string;
}

export class AgentRunMessageDto {
  @IsIn(['stop', 'redirect']) kind: AgentRunMessageKind;
  @IsOptional() @IsString() @MaxLength(AGENT_RUN_TEXT_MAX) text?: string;
}

export class AgentSignalDto {
  @IsString() @MinLength(1) @MaxLength(100) key: string;
  @IsIn(['working', 'ended', 'lost']) kind: AgentSignalKind;
  @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER) seq: number;
}

/** No login: the key in the body is the only thing it accepts. */
@Controller('agent-runs')
export class AgentSignalController {
  constructor(private readonly agentRuns: AgentRunsService) {}

  @Post('signal')
  @HttpCode(HttpStatus.NO_CONTENT)
  signal(@Body() dto: AgentSignalDto): Promise<void> {
    return this.agentRuns.signal(dto.key, dto.kind, dto.seq);
  }
}

@Controller('agent-runs')
@UseGuards(JwtAuthGuard)
export class AgentRunsHeartbeatController {
  constructor(private readonly agentRuns: AgentRunsService) {}

  @Post('heartbeat')
  heartbeat(@Body() dto: AgentHeartbeatDto, @Req() req: AuthRequest) {
    return this.agentRuns.heartbeat(req.user.id, dto);
  }

  @Get()
  recent(@Req() req: AuthRequest) {
    return this.agentRuns.listRecent(req.user.id);
  }
}

@Controller('organizations/:orgId/projects/:projectId/agent-runs')
@UseGuards(JwtAuthGuard)
export class AgentRunsController {
  constructor(
    private readonly agentRuns: AgentRunsService,
    private readonly events: AgentRunsEventsService,
  ) {}

  @Get()
  list(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Req() req: AuthRequest,
  ) {
    return this.agentRuns.listActive(req.user.id, orgId, projectId);
  }

  @Sse('stream')
  @Header('X-Accel-Buffering', 'no')
  stream(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Req() req: AuthRequest,
  ): Observable<MessageEvent> {
    return from(this.agentRuns.assertMember(req.user.id, orgId, projectId)).pipe(
      mergeMap(() => this.events.stream(projectId, req.user.id)),
    );
  }

  @Post(':runId/messages')
  addMessage(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('runId', ParseUUIDPipe) runId: string,
    @Body() dto: AgentRunMessageDto,
    @Req() req: AuthRequest,
  ) {
    return this.agentRuns.addMessage(
      req.user.id,
      orgId,
      projectId,
      runId,
      dto.kind,
      dto.text,
    );
  }
}
