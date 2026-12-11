import {
  Body,
  CanActivate,
  Controller,
  ExecutionContext,
  Get,
  Injectable,
  Post,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { FileInterceptor } from '@nestjs/platform-express';
import { Request } from 'express';
import { appError } from '../errors/app-errors';
import {
  MobileEvidenceClaims,
  verifyMobileEvidenceToken,
} from './mobile-evidence-token.util';
import { parseQaChecklistItems } from './task-qa-checklist.util';
import { TaskActivityService } from './task-activity.service';
import { TaskEvidenceService } from './task-evidence.service';
import { TasksService } from './tasks.service';

const MAX_MOTIVO_LENGTH = 500;

interface MobileRequest extends Request {
  mobileUpload: MobileEvidenceClaims;
}

/** Accepts only a valid scoped mobile upload token; normal user JWTs are rejected. */
@Injectable()
export class MobileEvidenceGuard implements CanActivate {
  private readonly jwt: JwtService;

  constructor(config: ConfigService) {
    this.jwt = new JwtService({
      secret: config.get<string>('JWT_SECRET', 'change-me'),
    });
  }

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<MobileRequest>();
    const header = req.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    const claims = token ? verifyMobileEvidenceToken(this.jwt, token) : null;
    if (!claims) {
      throw appError('AUTH_MOBILE_UPLOAD_TOKEN');
    }
    req.mobileUpload = claims;
    return true;
  }
}

@Controller('mobile-evidence-upload')
@UseGuards(MobileEvidenceGuard)
export class MobileEvidenceUploadController {
  constructor(
    private readonly tasksService: TasksService,
    private readonly evidenceService: TaskEvidenceService,
    private readonly activityService: TaskActivityService,
  ) {}

  @Get('context')
  async context(@Req() req: MobileRequest) {
    const c = req.mobileUpload;
    const task = await this.tasksService.findOne(
      c.sub,
      c.orgId,
      c.projectId,
      c.taskId,
    );
    return {
      displayId: task.displayId,
      taskTitle: task.title,
      stepLabel: this.stepLabel(task.testDescription, c.checklistItemId),
      expiresAt: this.expiresAt(req),
    };
  }

  @Post('files')
  @UseInterceptors(FileInterceptor('file'))
  async upload(
    @Req() req: MobileRequest,
    @UploadedFile() file: Express.Multer.File,
    @Body('caption') caption?: string,
  ) {
    const c = req.mobileUpload;
    const saved = await this.evidenceService.upload(
      c.sub,
      c.orgId,
      c.projectId,
      c.taskId,
      file,
      c.checklistItemId,
    );
    const motivo = (caption ?? '').trim().slice(0, MAX_MOTIVO_LENGTH);
    if (motivo) {
      const task = await this.tasksService.findOne(
        c.sub,
        c.orgId,
        c.projectId,
        c.taskId,
      );
      const label = this.stepLabel(task.testDescription, c.checklistItemId);
      await this.activityService.createComment(
        c.sub,
        c.orgId,
        c.projectId,
        c.taskId,
        { body: `Motivo (celular, ${label}): ${motivo}` },
      );
    }
    return {
      evidenceId: saved.id,
      fileName: saved.originalFilename,
      mimeType: saved.mimeType,
    };
  }

  private stepLabel(testDescription: string | null, itemId: string): string {
    return (
      parseQaChecklistItems(testDescription).find((i) => i.id === itemId)
        ?.label ?? itemId
    );
  }

  private expiresAt(req: MobileRequest): string {
    const token = (req.headers.authorization ?? '').slice(7);
    const { exp } = new JwtService().decode(token) as { exp: number };
    return new Date(exp * 1000).toISOString();
  }
}
