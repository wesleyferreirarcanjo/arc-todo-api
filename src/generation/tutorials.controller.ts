import { Body, Controller, Param, ParseUUIDPipe, Post, Req, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Request } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { MAX_BYTES } from './assets.service';
import { TutorialsService } from './tutorials.service';

type Input = Parameters<TutorialsService['execute']>[3];

@Controller('projects/:projectId/generation/tutorials')
@UseGuards(JwtAuthGuard)
export class TutorialsController {
  constructor(private service: TutorialsService) {}

  @Post(['list','get','generate','render','retake','poll','renew','failed'])
  execute(@Param('projectId',ParseUUIDPipe) project: string, @Req() req: Request & { user: {id: string} },
          @Body() body: Input) {
    return this.service.execute(req.user.id,project,req.path.split('/').filter(Boolean).pop()!,body);
  }

  @Post('finish')
  @UseInterceptors(FileInterceptor('file', {limits:{files:1, fileSize:MAX_BYTES, fields:3}}))
  finish(@Param('projectId',ParseUUIDPipe) project: string, @Req() req: Request & { user: {id: string} },
         @Body() body: Input, @UploadedFile() file: Express.Multer.File) {
    return this.service.execute(req.user.id,project,'finish',body,file);
  }
}
