import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { ChatsService } from './chats.service';
import { ChatEventsQueryDto, ChatStreamQueryDto, OpenChatDto, SendChatMessageDto } from './dto/chats.dto';

interface AuthRequest extends Request {
  user: { id: string };
}

/** Computer chats of a Windows PC. Owner only, checked on every call. */
@Controller('machines/:id/chats')
@UseGuards(JwtAuthGuard)
export class ChatsController {
  constructor(private readonly chats: ChatsService) {}

  @Get()
  list(@Param('id', ParseUUIDPipe) id: string, @Req() req: AuthRequest) {
    return this.chats.ask(id, req.user.id, { op: 'list' });
  }

  @Post()
  open(@Param('id', ParseUUIDPipe) id: string, @Req() req: AuthRequest, @Body() dto: OpenChatDto) {
    const { chatId, project, ai } = dto;
    return this.chats.ask(id, req.user.id, { op: 'open', chatId, project, ai });
  }

  @Get('stream')
  stream(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: AuthRequest,
    @Query() query: ChatStreamQueryDto,
    @Headers('last-event-id') lastEventId: string | undefined,
    @Res() response: Response,
  ) {
    const resumed = /^\d{1,15}$/.test(lastEventId ?? '') ? Number(lastEventId) : undefined;
    return this.chats.stream(id, req.user.id, query.chat, resumed ?? query.after ?? 0, response);
  }

  @Post(':chatId/messages')
  send(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('chatId', ParseUUIDPipe) chatId: string,
    @Req() req: AuthRequest,
    @Body() dto: SendChatMessageDto,
  ) {
    const { messageId, text } = dto;
    return this.chats.ask(id, req.user.id, { op: 'send', chatId, messageId, text });
  }

  @Post(':chatId/stop')
  stop(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('chatId', ParseUUIDPipe) chatId: string,
    @Req() req: AuthRequest,
  ) {
    return this.chats.ask(id, req.user.id, { op: 'stop', chatId });
  }

  @Get(':chatId/events')
  events(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('chatId', ParseUUIDPipe) chatId: string,
    @Req() req: AuthRequest,
    @Query() query: ChatEventsQueryDto,
  ) {
    return this.chats.ask(id, req.user.id, { op: 'events', chatId, after: query.after ?? 0 });
  }
}
