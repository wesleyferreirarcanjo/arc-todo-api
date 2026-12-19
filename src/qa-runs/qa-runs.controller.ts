import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Runner, Start, Observation, Authorization } from './runner';

type User = { user: { id: string } };
type Report = Observation & { branchId: string; expectedSeq: number };
type Claim = { worker: string; capabilities: string[] };

@UseGuards(JwtAuthGuard)
@Controller('projects/:projectId/qa-runs')
export class QaRunsController {
  constructor(private runner: Runner) {}

  @Post()
  async start(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Req() req: User,
    @Body() body: Start & { requestId: string },
  ) {
    const runIds = await this.runner.start({ ...body, projectId, userId: req.user.id }, body?.requestId);
    return { runIds };
  }

  @Get(':id')
  progress(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Req() req: User,
    @Param('id') id: string,
  ) {
    return this.runner.progress(projectId, req.user.id, id);
  }

  @Post(':id/stop')
  stop(@Param('projectId', ParseUUIDPipe) projectId: string, @Req() req: User, @Param('id') id: string) {
    return this.runner.stop(projectId, req.user.id, id);
  }

  @Post(':id/approve')
  approve(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Req() req: User,
    @Param('id') id: string,
    @Body() body: { challengeId: string },
  ) {
    return this.runner.approve(projectId, req.user.id, id, body.challengeId);
  }

  @Post(':id/checkpoint')
  checkpoint(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Req() req: User,
    @Param('id') id: string,
    @Body() body: { branchId: string; expectedSeq: number },
  ) {
    return this.runner.checkpoint(projectId, req.user.id, id, body.branchId, body.expectedSeq);
  }
}

function authenticate(header?: string) {
  const secret = process.env.QA_RUNNER_TOKEN;
  const expected = Buffer.from('Bearer ' + secret);
  const actual = Buffer.from(header ?? '');
  if (!secret || actual.length !== expected.length || !timingSafeEqual(actual, expected))
    throw new UnauthorizedException();
}

@Controller('qa-runs')
export class QaWorkerController {
  constructor(private runner: Runner) {}

  @Post('claim')
  claim(@Headers('authorization') header: string, @Body() body: Claim) {
    authenticate(header);
    return this.runner.claim(body.worker, body.capabilities);
  }

  @Post(':id/authorize')
  authorize(
    @Headers('authorization') header: string,
    @Param('id') id: string,
    @Body() body: Authorization,
  ) {
    authenticate(header);
    return this.runner.authorize(id, body);
  }

  @UseGuards(JwtAuthGuard)
  @Post('local/:id/authorize')
  localAuthorize(@Req() req: User, @Param('id') id: string, @Body() body: Authorization) {
    return this.runner.authorize(id, body, req.user.id);
  }

  @Post(':id/advance')
  advance(@Headers('authorization') header: string, @Param('id') id: string, @Body() body: Report) {
    authenticate(header);
    return this.runner.advance(id, body.branchId, body.expectedSeq, body);
  }

  @UseGuards(JwtAuthGuard)
  @Post('local/claim')
  localClaim(@Req() req: User, @Body() body: Claim) {
    return this.runner.claim(body.worker, body.capabilities, req.user.id);
  }

  @UseGuards(JwtAuthGuard)
  @Post('local/:id/advance')
  localAdvance(@Req() req: User, @Param('id') id: string, @Body() body: Report) {
    return this.runner.advance(id, body.branchId, body.expectedSeq, body, req.user.id);
  }
}
