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
  Req,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { WorkflowRevisions } from './revisions';
import { WorkflowDraft } from './workflow.entity';
import { WorkflowsService } from './workflows.service';

type AuthRequest = { user: { id: string } };

/** Project-independent workflow library. Members see linked workflows only; the owner manages links. */
@Controller('workflows')
@UseGuards(JwtAuthGuard)
export class WorkflowLibraryController {
  constructor(
    private readonly service: WorkflowsService,
    private readonly revisions: WorkflowRevisions,
  ) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  list(@Req() req: AuthRequest) {
    return this.service.library(req.user.id);
  }

  @Post()
  create(
    @Req() req: AuthRequest,
    @Body('draft') draft: WorkflowDraft,
    @Body('projectIds') projectIds?: unknown,
  ) {
    return this.service.createWorkflow(req.user.id, draft, projectIds ?? []);
  }

  @Get(':workflowId')
  @Header('Cache-Control', 'private, no-store')
  detail(
    @Param('workflowId', ParseUUIDPipe) id: string,
    @Req() req: AuthRequest,
  ) {
    return this.service.getWorkflow(req.user.id, id);
  }

  @Put(':workflowId/projects')
  link(
    @Param('workflowId', ParseUUIDPipe) id: string,
    @Req() req: AuthRequest,
    @Body('projectIds') projectIds: unknown,
  ) {
    return this.service.replaceLinks(req.user.id, id, projectIds);
  }

  @Post(':workflowId/revisions')
  save(
    @Param('workflowId', ParseUUIDPipe) id: string,
    @Req() req: AuthRequest,
    @Body('baseRevision') base: number,
    @Body('draft') draft: WorkflowDraft,
  ) {
    return this.revisions.saveRevision(null, id, base, draft, req.user.id);
  }

  @Get(':workflowId/revisions/:revision')
  revision(
    @Param('workflowId', ParseUUIDPipe) id: string,
    @Param('revision', ParseIntPipe) revision: number,
    @Req() req: AuthRequest,
  ) {
    return this.revisions.getRevision(null, id, revision, req.user.id);
  }
}
