import { verificationRoute } from '../qa-runs/verification-enabled';
import { VerificationPolicy, PolicyChange, Recovery } from './verification-policy';
import type { UpgradeSelection } from '../tasks/verification-preview';
import { Schedules } from './schedules';
import type { Reply } from './exceptions';
import { Command, View } from './control';
import {
  Body,
  Controller,
  Get,
  Headers,
  Header,
  Query,
  Sse,
  ParseIntPipe,
  DefaultValuePipe,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { Reporting, Routing } from './reporting';
import { Decisions } from './decisions';
import { ReviewInbox, InboxChange } from './review-inbox';
import { Events } from './events';
import { timer, exhaustMap, map, takeWhile } from 'rxjs';
import { timingSafeEqual } from 'node:crypto';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Runner, Start, Observation, Authorization, LocalTarget } from './runner';

type User = { user: { id: string } };
type Report = Observation & { branchId: string; expectedSeq: number };
type Claim = { worker: string; capabilities: string[] };

@UseGuards(JwtAuthGuard)
@Controller('qa-runs/review-inbox')
export class ReviewInboxController {
  constructor(private inbox: ReviewInbox) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  list(@Req() req: User,
    @Query('offset', new DefaultValuePipe(0), ParseIntPipe) offset: number,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number) {
    return this.inbox.list(req.user.id, offset, limit);
  }

  @Put()
  @Header('Cache-Control', 'private, no-store')
  change(@Req() req: User, @Body() input: InboxChange) {
    return this.inbox.change(req.user.id, input);
  }
}

@UseGuards(JwtAuthGuard)
@Controller('projects/:projectId/qa-runs')
export class QaRunsController {
  constructor(
    private runner: Runner,
    private events: Events,
    private decisions: Decisions,
    private reporting: Reporting,
    private schedules: Schedules,
    private verification: VerificationPolicy,
  ) {}

  @verificationRoute(Get('verification'))
  @Header('Cache-Control', 'private, no-store')
  verificationBoard(@Param('projectId', ParseUUIDPipe) project: string, @Req() req: User) {
    return this.verification.board(project, req.user.id);
  }

  @verificationRoute(Post('verification/preview'))
  @Header('Cache-Control', 'private, no-store')
  previewUpgrade(@Param('projectId', ParseUUIDPipe) project: string, @Req() req: User, @Body() input: UpgradeSelection) {
    return this.verification.previewUpgrade(project, req.user.id, input);
  }

  @verificationRoute(Post('verification/enrollment'))
  @Header('Cache-Control', 'private, no-store')
  applySelection(@Param('projectId', ParseUUIDPipe) project: string, @Req() req: User,
    @Body() input: import('../tasks/verification-enrollment').EnrollmentRequest) {
    return this.verification.applySelection(project, req.user.id, input);
  }

  @verificationRoute(Post('verification/recovery'))
  @Header('Cache-Control', 'private, no-store')
  recovery(@Param('projectId', ParseUUIDPipe) project: string, @Req() req: User, @Body() input: Recovery) {
    return this.verification.recovery(project, req.user.id, input);
  }

  @verificationRoute(Get('verification/:taskId'))
  @Header('Cache-Control', 'private, no-store')
  capabilities(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Param('taskId', ParseUUIDPipe) task: string,
    @Req() req: User,
  ) {
    return this.verification.verificationCapabilities(project, req.user.id, task);
  }

  @verificationRoute(Put('verification'))
  changeVerification(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Req() req: User,
    @Body() input: PolicyChange,
  ) {
    return this.verification.change(project, req.user.id, input);
  }

  @Get('schedules')
  @Header('Cache-Control', 'private, no-store')
  listSchedules(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Req() req: User,
    @Query('environmentRef', new ParseUUIDPipe({ optional: true })) environment?: string,
  ) {
    return this.schedules.overview(project, req.user.id, environment);
  }

  @Post('schedules')
  createSchedule(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Req() req: User,
    @Body() input: unknown,
  ) {
    return this.schedules.create(project, req.user.id, input);
  }

  @Patch('schedules/:id')
  updateSchedule(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Req() req: User,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: unknown,
  ) {
    return this.schedules.update(project, req.user.id, id, input);
  }

  @Get('viewport-preset')
  @Header('Cache-Control', 'private, no-store')
  preset(@Param('projectId', ParseUUIDPipe) project: string, @Req() req: User) {
    return this.events.preset(project, req.user.id);
  }

  @Post('viewport-preset')
  savePreset(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Req() req: User,
    @Body() body: { widths: number[]; discover: boolean },
  ) {
    return this.events.savePreset(project, req.user.id, body);
  }

  @Post(':id/baselines/:seq')
  approveBaseline(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('seq', ParseIntPipe) seq: number,
    @Req() req: User,
    @Body() body: { expectedRevision: number },
  ) {
    return this.events.approveBaseline(project, req.user.id, id, seq, body?.expectedRevision);
  }

  @Get(':id/readiness')
  @Header('Cache-Control', 'private, no-store')
  async readiness(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Req() req: User,
    @Param('id') id: string,
  ) {
    return (await this.runner.offline(project, req.user.id, id)).summary;
  }
  @Post(':id/learn')
  async learn(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Req() req: User,
    @Param('id') id: string,
    @Body('branchId', ParseUUIDPipe) branch: string,
    @Body('actions') actions?: unknown,
  ) {
    return (await this.runner.offline(project, req.user.id, id, branch, true, actions)).summary;
  }
  @Post(':id/replay')
  replay(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Req() req: User,
    @Param('id') id: string,
    @Body() body: { branchId: string; requestId: string; clef?: boolean },
  ) {
    return this.runner.replay(project, req.user.id, id, body.branchId, body.requestId, body.clef);
  }
  @Get(':id/export/:branchId')
  @Header('Content-Type', 'text/plain; charset=utf-8')
  @Header('Cache-Control', 'private, no-store')
  @Header('Content-Disposition', 'attachment; filename="workflow.spec.ts"')
  download(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Req() req: User,
    @Param('id') id: string,
    @Param('branchId', ParseUUIDPipe) branch: string,
  ) {
    return this.runner.export(project, req.user.id, id, branch);
  }
  @Get('evidence-policy')
  @Header('Cache-Control', 'private, no-store')
  evidencePolicy(@Param('projectId', ParseUUIDPipe) project: string, @Req() req: User) {
    return this.events.evidencePolicy(project, req.user.id);
  }

  @Put('evidence-policy')
  @Header('Cache-Control', 'private, no-store')
  setEvidencePolicy(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Req() req: User,
    @Body() input: unknown,
  ) {
    return this.events.setEvidencePolicy(project, req.user.id, input);
  }

  @Get('summaries')
  @Header('Cache-Control', 'private, no-store')
  summaries(@Param('projectId', ParseUUIDPipe) project: string, @Req() req: User) {
    return this.events.summaries(project, req.user.id);
  }

  @Get(':id/findings')
  @Header('Cache-Control', 'private, no-store')
  findings(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Req() req: User,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.reporting.list(project, req.user.id, id);
  }
  @Post(':id/findings/:findingId/route')
  routeFinding(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Req() req: User,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('findingId', ParseUUIDPipe) findingId: string,
    @Body() input: Routing,
  ) {
    return this.reporting.routeFinding(project, req.user.id, id, findingId, input);
  }

  @verificationRoute(Get('reviews'))
  @Header('Cache-Control', 'private, no-store')
  reviews(@Param('projectId', ParseUUIDPipe) project: string, @Req() req: User) {
    return this.runner.exceptions.reviews(project, req.user.id);
  }

  @Get('exceptions')
  @Header('Cache-Control', 'private, no-store')
  exceptions(@Param('projectId', ParseUUIDPipe) project: string, @Req() req: User) {
    return this.runner.exceptions.list(project, req.user.id);
  }

  @Post('exceptions/:id/open')
  @Header('Cache-Control', 'private, no-store')
  openException(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Req() req: User,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() context: { tabId?: string; stateRef?: string },
  ) {
    return this.runner.exceptions.open(project, req.user.id, id, context);
  }

  @Post('exceptions/:id/resolve')
  resolveException(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Req() req: User,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() reply: Reply,
  ) {
    return this.runner.exceptions.resolveHuman(project, req.user.id, id, reply);
  }

  @Get('decisions')
  @Header('Cache-Control', 'private, no-store')
  pending(
    @Param('projectId', ParseUUIDPipe) p: string,
    @Req() req: User,
    @Query('cursor') cursor?: string,
  ) {
    return this.decisions.pending(p, req.user.id, cursor);
  }
  @Post('decisions/:requestId/answer')
  answer(
    @Param('projectId', ParseUUIDPipe) p: string,
    @Req() req: User,
    @Param('requestId', ParseUUIDPipe) id: string,
    @Body() body: { seq: number; response: { action: string } },
  ) {
    return this.decisions.answer(p, req.user.id, id, body.seq, body.response);
  }
  @Post('decisions/:requestId/reclaim')
  reclaim(
    @Param('projectId', ParseUUIDPipe) p: string,
    @Req() req: User,
    @Param('requestId', ParseUUIDPipe) id: string,
    @Body() body: { seq: number },
  ) {
    return this.decisions.reclaim(p, req.user.id, id, body.seq);
  }

  @Get(':id/live')
  @Header('Cache-Control', 'private, no-store')
  live(
    @Param('projectId', ParseUUIDPipe) p: string,
    @Req() req: User,
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('x-qa-lease') lease?: string,
  ) {
    return this.runner.live(p, req.user.id, id, lease);
  }
  @Post(':id/control')
  control(
    @Param('projectId', ParseUUIDPipe) p: string,
    @Req() req: User,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: Command,
  ) {
    return this.runner.control(p, req.user.id, id, body);
  }
  @Get(':id/snapshot')
  @Header('Cache-Control', 'private, no-store')
  snapshot(
    @Param('projectId', ParseUUIDPipe) p: string,
    @Req() req: User,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.events.read(p, req.user.id, id);
  }
  @Get(':id/events')
  @Header('Cache-Control', 'private, no-store')
  incremental(
    @Param('projectId', ParseUUIDPipe) p: string,
    @Req() req: User,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('afterSeq', new DefaultValuePipe(0), ParseIntPipe) after: number,
  ) {
    return this.events.read(p, req.user.id, id, after);
  }
  @Sse(':id/stream')
  @Header('X-Accel-Buffering', 'no')
  stream(
    @Param('projectId', ParseUUIDPipe) p: string,
    @Req() req: User,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('afterSeq', new DefaultValuePipe(0), ParseIntPipe) after: number,
  ) {
    return timer(0, 1000).pipe(
      exhaustMap(() => this.events.read(p, req.user.id, id, after)),
      takeWhile((data) => !data.reload, true),
      map((data) => {
        after = data.lastSeq;
        return { data, id: String(after) };
      }),
    );
  }
  @Get(':id/artifacts/:ref')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  artifact(
    @Param('projectId', ParseUUIDPipe) p: string,
    @Req() req: User,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('ref') ref: string,
  ) {
    return this.events.artifact(p, req.user.id, id, ref);
  }

  @Post()
  async start(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Req() req: User,
    @Body() body: Start & { requestId: string; goalId?: string; lineId?: string },
  ) {
    const { goalId, lineId, ...start } = body;
    const runIds = await this.runner.start(
      { ...start, projectId, userId: req.user.id },
      body?.requestId,
    );
    if (goalId === undefined) return { runIds };
    const linkError = await this.runner.attachGoal(projectId, runIds, goalId, lineId);
    return { runIds, ...(linkError && { linkError }) };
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
  stop(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Req() req: User,
    @Param('id') id: string,
  ) {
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

  @Post(':id/live')
  publish(
    @Headers('authorization') header: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: View,
  ) {
    authenticate(header);
    return this.runner.publish(id, body);
  }
  @Post('claim')
  claim(@Headers('authorization') header: string, @Body() body: Claim) {
    authenticate(header);
    return this.runner.claim(body.worker, body.capabilities);
  }

  @verificationRoute(Post(':id/verification'))
  verifyLease(
    @Headers('authorization') header: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: Authorization,
  ) {
    authenticate(header);
    return this.runner.verifyLease(id, body);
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
  localClaim(@Req() req: User, @Body() body: Claim & { target: LocalTarget }) {
    return this.runner.claim(body.worker, body.capabilities, req.user.id, body.target);
  }

  @UseGuards(JwtAuthGuard)
  @Post('local/:id/advance')
  @Header('Cache-Control', 'private, no-store')
  localAdvance(@Req() req: User, @Param('id') id: string, @Body() body: Report) {
    return this.runner.advance(id, body.branchId, body.expectedSeq, body, req.user.id);
  }
}
