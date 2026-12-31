import { Controller, HttpCode, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { GoalImportService } from './goal-import.service';

interface AuthRequest extends Request {
  user: { id: string };
}

/** Admin only; the service checks it. */
@Controller('organizations/:orgId/projects/:projectId/goals/import')
@UseGuards(JwtAuthGuard)
export class GoalImportController {
  constructor(private readonly imports: GoalImportService) {}

  @Post('preview')
  @HttpCode(200)
  preview(@Param('orgId') orgId: string, @Param('projectId') projectId: string, @Req() req: AuthRequest) {
    return this.imports.preview(req.user.id, orgId, projectId);
  }

  @Post()
  run(@Param('orgId') orgId: string, @Param('projectId') projectId: string, @Req() req: AuthRequest) {
    return this.imports.run(req.user.id, orgId, projectId);
  }

  @Post(':importId/undo')
  @HttpCode(200)
  undo(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('importId', ParseUUIDPipe) importId: string,
    @Req() req: AuthRequest,
  ) {
    return this.imports.undo(req.user.id, orgId, projectId, importId);
  }
}
