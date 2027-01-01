import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { appError } from '../errors/app-errors';
import { CreateNoticeDto, ListNewsDto, SeenNewsDto, UpdateNewsDto } from './dto/news.dto';
import { NewsService } from './news.service';

interface AuthRequest extends Request {
  user: { id: string; username: string };
}

const entryId = new ParseUUIDPipe({ exceptionFactory: () => appError('NEWS_NOT_FOUND') });

@Controller('news')
@UseGuards(JwtAuthGuard)
export class NewsController {
  constructor(private readonly news: NewsService) {}

  @Get()
  list(@Query() query: ListNewsDto, @Req() req: AuthRequest) {
    return this.news.list(req.user.id, query);
  }

  @Get('count')
  count(@Req() req: AuthRequest) {
    return this.news.count(req.user.id);
  }

  @Post('seen')
  @HttpCode(200)
  seen(@Body() dto: SeenNewsDto, @Req() req: AuthRequest) {
    return this.news.seen(req.user.id, dto.until);
  }

  @Post()
  create(@Body() dto: CreateNoticeDto, @Req() req: AuthRequest) {
    return this.news.create(req.user.id, dto);
  }

  @Patch(':id')
  update(@Param('id', entryId) id: string, @Body() dto: UpdateNewsDto, @Req() req: AuthRequest) {
    return this.news.update(req.user.id, id, dto);
  }

  @Post(':id/take-down')
  @HttpCode(200)
  takeDown(@Param('id', entryId) id: string, @Req() req: AuthRequest) {
    return this.news.takeDown(req.user.id, id);
  }

  @Post(':id/put-back')
  @HttpCode(200)
  putBack(@Param('id', entryId) id: string, @Req() req: AuthRequest) {
    return this.news.putBack(req.user.id, id);
  }
}
