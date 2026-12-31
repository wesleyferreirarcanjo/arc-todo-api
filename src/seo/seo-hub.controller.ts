import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { SeoSitesService } from './seo-sites.service';

interface AuthRequest extends Request {
  user: { id: string; username: string };
}

@Controller('seo-sites')
@UseGuards(JwtAuthGuard)
export class SeoHubController {
  constructor(private readonly seoSitesService: SeoSitesService) {}

  @Get()
  findAll(@Req() req: AuthRequest) {
    return this.seoSitesService.findAllAccessible(req.user.id);
  }
}
