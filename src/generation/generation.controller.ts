import { DesignReviewService } from './design-review.service';
import { DesignAuditService } from './design-audit.service';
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
  constructor(private readonly reviews: DesignReviewService, private readonly audit: DesignAuditService, private readonly service: GenerationService, private readonly assets: GenerationAssetsService) {}

  @Post(['design-audit/start','design-audit/findings','design-audit/observe'])
  @Header('Cache-Control', 'private, no-store')
  async designAudit(@Param('projectId', ParseUUIDPipe) project: string, @Req() req: Request & { user: { id: string } },
              @Body() body: Parameters<DesignAuditService['start']>[2] & Parameters<DesignAuditService['findings']>[2] &
                Parameters<DesignAuditService['observe']>[2]) {
    const method = req.path.split('/').filter(Boolean).pop() as 'start'|'findings'|'observe';
    const result = await this.audit[method](req.user.id,project,body);
    if (method === 'observe' || method === 'start') {
      const auditId = 'jobId' in result ? result.jobId : body.jobId;
      await this.reviews.complete(req.user.id,project,auditId);
    }
    return result;
  }

  @Post(['design-audit/create_tasks','design-audit/review'])
  @Header('Cache-Control', 'private, no-store')
  designReview(@Param('projectId', ParseUUIDPipe) project:string, @Req() req:Request & {user:{id:string}},
    @Body() body:Parameters<DesignReviewService['create']>[2] & Parameters<DesignReviewService['review']>[2]) {
    return req.path.endsWith('/review') ? this.reviews.review(req.user.id,project,body)
      : this.reviews.create(req.user.id,project,body);
  }

  @Post('design-audit/approval')
  @Header('Cache-Control', 'private, no-store')
  auditApproval(@Param('projectId', ParseUUIDPipe) project: string, @Req() req: Request & { user: { id: string } },
                @Body() body: Parameters<DesignAuditService['approval']>[2]) {
    return this.audit.approval(req.user.id,project,body);
  }

  @Get('design-audit/evidence/:auditId/:findingId/:view')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  designEvidence(@Param('projectId', ParseUUIDPipe) project: string, @Req() req: Request & { user: { id: string } },
                 @Param('auditId', ParseUUIDPipe) auditId: string, @Param('findingId') findingId: string, @Param('view') view: string) {
    return this.audit.evidence(req.user.id,project,auditId,findingId,view);
  }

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
