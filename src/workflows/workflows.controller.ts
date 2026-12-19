import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { WorkflowRevisions } from './revisions';
import { WorkflowDraft } from './workflow.entity';
import { WorkflowsService } from './workflows.service';

type AuthRequest = { user: { id: string } };

@Controller('projects/:projectId/workflows')
@UseGuards(JwtAuthGuard)
export class WorkflowsController {
  constructor(
    private readonly service: WorkflowsService,
    private readonly revisions: WorkflowRevisions,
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

  @Get('map')
  @Header('Cache-Control', 'private, no-store')
  map(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Req() req: AuthRequest,
    @Query() query: Record<string, string>,
  ) {
    return this.service.readMap(project, req.user.id, query);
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
