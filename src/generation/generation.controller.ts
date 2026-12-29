import { Body, Controller, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { GenerationService, GenerationInput } from './generation.service';

@Controller('projects/:projectId/generation')
@UseGuards(JwtAuthGuard)
export class GenerationController {
  constructor(private readonly service: GenerationService) {}

  @Post(['plan', 'start', 'status', 'claim', 'checkpoint', 'cancel', 'resume'])
  execute(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Req() req: Request & { user: { id: string } },
    @Body() body: GenerationInput,
  ) {
    return this.service.execute(req.user.id, projectId, req.path.split('/').filter(Boolean).pop()!, body);
  }
}
