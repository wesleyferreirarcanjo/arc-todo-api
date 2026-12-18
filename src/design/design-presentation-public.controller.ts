import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';
import { DesignPresentationLinksService } from './design-presentation-links.service';
import { UnlockPresentationDto } from './dto/presentation.dto';
import { PresentationAccessGuard, PresentationRequest } from './presentation-access.guard';

/** Applied to every anonymous presentation response, errors included (middleware runs before guards). */
export function presentationPublicHeaders(_req: Request, res: Response, next: NextFunction) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive, nosnippet');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
}

/**
 * The only Arc Todo routes without a login (#arc-1069, BR-ACL-13 exception). No JWT guard:
 * unlock takes the link password; reads take the short-lived presentation access token.
 */
@Controller('public/presentations/:token')
export class DesignPresentationPublicController {
  constructor(private readonly links: DesignPresentationLinksService) {}

  @Post('unlock')
  @HttpCode(200)
  unlock(@Param('token') token: string, @Body() dto: UnlockPresentationDto) {
    return this.links.unlock(token, dto.password);
  }

  @Get('slides')
  @UseGuards(PresentationAccessGuard)
  slides(@Req() req: PresentationRequest) {
    return this.links.slides(req.presentationLink);
  }

  @Get('slides/:n')
  @UseGuards(PresentationAccessGuard)
  async slide(@Param('n', ParseIntPipe) n: number, @Req() req: PresentationRequest, @Res() res: Response) {
    const stream = await this.links.slideStream(req.presentationLink, n);
    res.setHeader('Content-Type', 'image/png');
    stream.pipe(res);
  }

  @Get('pdf')
  @UseGuards(PresentationAccessGuard)
  async pdf(@Req() req: PresentationRequest, @Res() res: Response) {
    const stream = await this.links.pdfStream(req.presentationLink);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="presentation.pdf"');
    stream.pipe(res);
  }
}
