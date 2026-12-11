import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Req,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { FileInterceptor } from '@nestjs/platform-express';
import { Request, Response } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { appError } from '../errors/app-errors';
import { signMobileEvidenceToken } from './mobile-evidence-token.util';
import { parseQaChecklistItems } from './task-qa-checklist.util';
import { TaskEvidenceService } from './task-evidence.service';
import { TasksService } from './tasks.service';

interface AuthRequest extends Request {
  user: { id: string; username: string };
}

@Controller('organizations/:orgId/projects/:projectId/tasks/:taskId/evidence')
@UseGuards(JwtAuthGuard)
export class TaskEvidenceController {
  private readonly jwt: JwtService;

  constructor(
    private readonly evidenceService: TaskEvidenceService,
    private readonly tasksService: TasksService,
    config: ConfigService,
  ) {
    this.jwt = new JwtService({
      secret: config.get<string>('JWT_SECRET', 'change-me'),
    });
  }

  /** Mints a 15-minute token that can only upload evidence to one checklist step. */
  @Post('mobile-token')
  async mobileToken(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('taskId') taskId: string,
    @Body('checklistItemId') checklistItemId: string | undefined,
    @Req() req: AuthRequest,
  ) {
    const task = await this.tasksService.findOne(
      req.user.id,
      orgId,
      projectId,
      taskId,
    );
    const step = parseQaChecklistItems(task.testDescription).find(
      (item) => item.id === checklistItemId,
    );
    if (!step) {
      throw appError('VAL_REQUEST');
    }
    const { token, expiresAt } = signMobileEvidenceToken(this.jwt, {
      sub: req.user.id,
      orgId,
      projectId,
      taskId,
      checklistItemId: step.id,
    });
    return { token, expiresAt, displayId: task.displayId, stepLabel: step.label };
  }

  @Get()
  list(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('taskId') taskId: string,
    @Req() req: AuthRequest,
  ) {
    return this.evidenceService.list(
      req.user.id,
      orgId,
      projectId,
      taskId,
    );
  }

  @Post()
  @UseInterceptors(FileInterceptor('file'))
  upload(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('taskId') taskId: string,
    @UploadedFile() file: Express.Multer.File,
    @Body('checklistItemId') checklistItemId: string | undefined,
    @Req() req: AuthRequest,
  ) {
    return this.evidenceService.upload(
      req.user.id,
      orgId,
      projectId,
      taskId,
      file,
      checklistItemId,
    );
  }

  @Get(':evidenceId/download')
  async download(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('taskId') taskId: string,
    @Param('evidenceId') evidenceId: string,
    @Req() req: AuthRequest,
    @Res() res: Response,
  ) {
    await this.evidenceService.download(
      req.user.id,
      orgId,
      projectId,
      taskId,
      evidenceId,
      res,
    );
  }

  @Delete(':evidenceId')
  remove(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('taskId') taskId: string,
    @Param('evidenceId') evidenceId: string,
    @Req() req: AuthRequest,
  ) {
    return this.evidenceService.remove(
      req.user.id,
      orgId,
      projectId,
      taskId,
      evidenceId,
    );
  }
}
