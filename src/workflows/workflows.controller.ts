import { verificationRoute } from '../qa-runs/verification-enabled';
import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { WorkflowRevisions } from './revisions';
import { WorkflowImpact } from './impact';
import { Delivery } from './impact.entity';
import { WorkflowDraft } from './workflow.entity';
import type { TestEnvironmentInput } from './test-environment';
import { FlowCoverageService } from './flow-coverage.service';
import { WorkflowsService } from './workflows.service';

type AuthRequest = { user: { id: string } };

@Controller('projects/:projectId/workflows')
@UseGuards(JwtAuthGuard)
export class WorkflowsController {
  constructor(
    private readonly impact: WorkflowImpact,
    private readonly service: WorkflowsService,
    private readonly revisions: WorkflowRevisions,
    private readonly flowCoverage: FlowCoverageService,
  ) {}

  @Get()
  list(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Req() req: AuthRequest,
    @Query('query') query?: string,
    @Query('module') module?: string,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
    @Query('order') order?: string,
    @Query('result') result?: string,
  ) {
    return this.service.listWorkflows(
      project,
      query,
      module,
      cursor,
      limit === undefined ? 50 : Number(limit),
      req.user.id,
      order,
      result,
    );
  }

  @Get('coverage')
  @Header('Cache-Control', 'private, no-store')
  coverage(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Req() req: AuthRequest,
    @Query('mapId') mapId?: string,
  ) {
    return this.flowCoverage.read(req.user.id, project, mapId);
  }

  @Put('flow-skips')
  saveFlowSkip(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Req() req: AuthRequest,
    @Body('mapId') mapId: unknown,
    @Body('featureId') featureId: unknown,
    @Body('caseId') caseId: unknown,
    @Body('reason') reason: unknown,
  ) {
    return this.flowCoverage.saveSkip(req.user.id, project, mapId, { featureId, caseId }, reason);
  }

  @Put(':workflowId/flows')
  saveFlows(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Param('workflowId', ParseUUIDPipe) id: string,
    @Req() req: AuthRequest,
    @Body('mapId') mapId: unknown,
    @Body('flows') flows: unknown,
  ) {
    return this.flowCoverage.saveFlows(req.user.id, project, id, mapId, flows);
  }

  @Post('impact')
  recordImpact(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Req() req: AuthRequest,
    @Body() delivery: Delivery,
  ) {
    return this.impact.recordImpact(project, req.user.id, delivery);
  }

  @Get('impact/:impactId/recommend')
  recommend(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Req() req: AuthRequest,
    @Param('impactId', ParseUUIDPipe) id: string,
  ) {
    return this.impact.recommend(project, req.user.id, id);
  }

  @Get(':workflowId/revisions/:revision/impact')
  @Header('Cache-Control', 'private, no-store')
  async listImpact(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Param('workflowId') id: string,
    @Param('revision', ParseIntPipe) revision: number,
    @Req() req: AuthRequest,
    @Query('environmentRef') env: string,
    @Query('buildRef') build?: string,
  ) {
    return this.impact.listImpact(
      await this.detail(project, id, revision, req),
      req.user.id,
      env,
      build,
    );
  }

  @Post(':workflowId/revisions/:revision/impact/review')
  async reviewImpact(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Param('workflowId') id: string,
    @Param('revision', ParseIntPipe) revision: number,
    @Req() req: AuthRequest,
    @Body('environmentRef') env: string,
    @Body('buildRef') build: string,
    @Body('runId') run: string,
  ) {
    return this.impact.review(
      await this.detail(project, id, revision, req),
      req.user.id,
      env,
      build,
      run,
    );
  }

  @Get('map')
  @Header('Cache-Control', 'private, no-store')
  map(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Req() req: AuthRequest,
    @Query() query: Record<string, string>,
  ) {
    return this.service.readMap(project, req.user.id, query);
  }

  @verificationRoute(Get('tests'))
  @Header('Cache-Control', 'private, no-store')
  tests(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Query('commit') commit: string,
    @Req() req: AuthRequest,
  ) {
    return this.service.discoverTests(project, commit, req.user.id);
  }

  @verificationRoute(Post('tests/import'))
  importTest(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Body('commit') commit: string,
    @Body('journeyId') journeyId: string,
    @Req() req: AuthRequest,
  ) {
    return this.service.importTest(project, commit, journeyId, req.user.id);
  }

  @verificationRoute(Get(':workflowId/revisions/:revision/export-preview'))
  @Header('Cache-Control', 'private, no-store')
  previewTest(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Param('workflowId', ParseUUIDPipe) workflow: string,
    @Param('revision', ParseIntPipe) revision: number,
    @Req() req: AuthRequest,
  ) {
    return this.service.previewTest(project, workflow, revision, req.user.id);
  }

  @Post('import')
  importRecording(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Req() req: AuthRequest,
    @Body('sourceId') sourceId: string,
    @Body('revision') revision: number,
    @Body('sanitizedWorkflowV1') recording: unknown,
  ) {
    return this.service.importRecording(
      project,
      sourceId,
      revision,
      recording,
      req.user.id,
    );
  }

  @Get('test-environments')
  @Header('Cache-Control', 'private, no-store')
  testEnvironments(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Req() req: AuthRequest,
  ) {
    return this.service.testEnvironments(req.user.id, project);
  }

  @Post('test-environments')
  saveTestEnvironment(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Req() req: AuthRequest,
    @Body() input: TestEnvironmentInput,
  ) {
    return this.service.saveTestEnvironment(req.user.id, project, input);
  }

  @Post(':workflowId/publish')
  publish(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Param('workflowId', ParseUUIDPipe) id: string,
    @Req() req: AuthRequest,
    @Body('revision', ParseIntPipe) revision: number,
  ) {
    return this.service.publish(req.user.id, project, id, revision);
  }

  @Post(':workflowId/revisions')
  save(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Param('workflowId') id: string,
    @Req() req: AuthRequest,
    @Body('baseRevision') base: number,
    @Body('draft') draft: WorkflowDraft,
  ) {
    return this.revisions.saveRevision(project, id, base, draft, req.user.id);
  }

  @Get(':workflowId/revisions/:revision')
  detail(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Param('workflowId') id: string,
    @Param('revision', ParseIntPipe) revision: number,
    @Req() req: AuthRequest,
  ) {
    return this.revisions.getRevision(project, id, revision, req.user.id);
  }

  @Get(':workflowId/revisions/:revision/screens')
  async screens(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Param('workflowId') id: string,
    @Param('revision', ParseIntPipe) revision: number,
    @Req() req: AuthRequest,
  ) {
    return (await this.detail(project, id, revision, req)).draft.screens;
  }
}
