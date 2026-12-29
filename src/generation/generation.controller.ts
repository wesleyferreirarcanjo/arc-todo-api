import { FileInterceptor } from '@nestjs/platform-express';
import { GenerationAssetsService, MAX_BYTES } from './assets.service';
import { requireInput } from './plan';
import { Get, Header, UploadedFile, UseInterceptors, Body, Controller, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { GenerationService, GenerationInput } from './generation.service';

@Controller('projects/:projectId/generation')
@UseGuards(JwtAuthGuard)
export class GenerationController {
  constructor(private readonly service: GenerationService, private readonly assets: GenerationAssetsService) {}

  @Post(['sources','source_save','asset'])
  resources(@Param('projectId', ParseUUIDPipe) project: string,
            @Req() req: Request & { user: { id: string } },
            @Body() body: Parameters<GenerationAssetsService['asset']>[2]) {
    const name = req.path.split('/').filter(Boolean).pop();
    const method = name === 'sources' ? 'sources' : name === 'source_save' ? 'save' : 'asset';
    return this.assets[method](req.user.id, project, body);
  }

  @Post('transfer/:id')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_BYTES, files: 1, fields: 0 } }))
  upload(@Param('projectId', ParseUUIDPipe) project: string, @Param('id', ParseUUIDPipe) id: string,
         @Req() req: Request & { user: { id: string } }, @UploadedFile() file: Express.Multer.File) {
    requireInput(file);
    return this.assets.transfer(req.user.id, project, id, file);
  }

  @Get('transfer/:id')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  download(@Param('projectId', ParseUUIDPipe) project: string, @Param('id', ParseUUIDPipe) id: string,
           @Req() req: Request & { user: { id: string } }) {
    return this.assets.transfer(req.user.id, project, id);
  }

  @Post(['plan', 'start', 'status', 'claim', 'checkpoint', 'cancel', 'resume'])
  execute(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Req() req: Request & { user: { id: string } },
    @Body() body: GenerationInput,
  ) {
    return this.service.execute(req.user.id, projectId, req.path.split('/').filter(Boolean).pop()!, body);
  }
}
