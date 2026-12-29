import { Body, Controller, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { DocumentationService, DocumentInput } from './documentation.service';

@Controller('projects/:projectId/documentation')
@UseGuards(JwtAuthGuard)
export class DocumentationController {
  constructor(private readonly service: DocumentationService) {}

  @Post(['plan','get','generate','edit','review','export'])
  execute(@Param('projectId', ParseUUIDPipe) project: string, @Req() req: Request & { user: { id: string } },
          @Body() body: DocumentInput) {
    return this.service.execute(req.user.id, project, req.path.split('/').filter(Boolean).pop()!, body);
  }
}
