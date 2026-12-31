import { Body, Controller, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { SkillLibraryService } from './skill-library.service';

type AuthRequest = { user: { id: string } };

@Controller('skill-library')
@UseGuards(JwtAuthGuard)
export class SkillLibraryController {
  constructor(private readonly library: SkillLibraryService) {}

  @Post('snapshots')
  snapshot(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.library.snapshot(req.user.id, body);
  }

  @Get('entries')
  list(@Req() req: AuthRequest, @Query() query: unknown) {
    return this.library.list(req.user.id, query);
  }

  @Get('entries/:id')
  detail(@Req() req: AuthRequest, @Param('id') id: string, @Query() query: unknown) {
    return this.library.detail(req.user.id, id, query);
  }

  @Post('entries/:id/share')
  share(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.library.share(req.user.id, id, body);
  }

  @Get('entries/:id/comments')
  comments(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.library.comments(req.user.id, id);
  }

  @Post('entries/:id/comments')
  comment(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.library.comment(req.user.id, id, body);
  }
}
