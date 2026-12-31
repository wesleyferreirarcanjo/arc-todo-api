import {
  Body,
  CanActivate,
  Controller,
  ExecutionContext,
  Get,
  HttpCode,
  HttpStatus,
  Injectable,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { appError } from '../errors/app-errors';
import { AnswerNeedDto, OpenNeedDto, UpdateRuleDto } from './dto/need.dto';
import { GoalsService } from './goals.service';
import { isPersonRequest } from './need.util';
import { NeedsService } from './needs.service';

interface AuthRequest extends Request {
  user: { id: string; username: string };
}

/** Answers and rules are a person's: no tool or script may write them. */
@Injectable()
export class PersonOnlyGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    if (!isPersonRequest(context.switchToHttp().getRequest<Request>().headers)) throw appError('NEED_PERSON_ONLY');
    return true;
  }
}

@Controller('organizations/:orgId/projects/:projectId')
@UseGuards(JwtAuthGuard)
export class NeedsController {
  constructor(
    private readonly needs: NeedsService,
    private readonly goals: GoalsService,
  ) {}

  @Post('goals/:goalId/needs')
  async open(
    @Param('projectId') projectId: string,
    @Param('goalId', ParseUUIDPipe) goalId: string,
    @Body() dto: OpenNeedDto,
    @Req() req: AuthRequest,
  ) {
    await this.needs.assertGoal(req.user.id, projectId, goalId);
    const need = await this.needs.open(goalId, dto.kind, dto.body, dto.agent ?? req.user.username);
    return { id: need.id, kind: need.kind, state: need.state };
  }

  @Post('goals/:goalId/needs/:needId/answer')
  @HttpCode(HttpStatus.OK)
  @UseGuards(PersonOnlyGuard)
  async answer(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('goalId', ParseUUIDPipe) goalId: string,
    @Param('needId', ParseUUIDPipe) needId: string,
    @Body() dto: AnswerNeedDto,
    @Req() req: AuthRequest,
  ) {
    await this.needs.assertNeed(req.user.id, projectId, goalId, needId);
    await this.needs.answer(req.user.id, needId, dto);
    return this.goals.findOne(req.user.id, orgId, projectId, goalId);
  }

  @Post('goals/:goalId/needs/:needId/undo')
  @HttpCode(HttpStatus.OK)
  @UseGuards(PersonOnlyGuard)
  async undo(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('goalId', ParseUUIDPipe) goalId: string,
    @Param('needId', ParseUUIDPipe) needId: string,
    @Req() req: AuthRequest,
  ) {
    await this.needs.assertNeed(req.user.id, projectId, goalId, needId);
    await this.needs.undo(req.user.id, needId);
    return this.goals.findOne(req.user.id, orgId, projectId, goalId);
  }

  @Get('rules')
  rules(@Param('projectId') projectId: string, @Req() req: AuthRequest) {
    return this.needs.listRules(req.user.id, projectId);
  }

  @Patch('rules/:ruleId')
  @UseGuards(PersonOnlyGuard)
  updateRule(
    @Param('projectId') projectId: string,
    @Param('ruleId', ParseUUIDPipe) ruleId: string,
    @Body() dto: UpdateRuleDto,
    @Req() req: AuthRequest,
  ) {
    return this.needs.updateRule(req.user.id, projectId, ruleId, dto);
  }
}
