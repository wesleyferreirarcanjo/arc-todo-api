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
import { appError } from '../errors/app-errors';
import { isPersonRequest } from '../goals/need.util';
import { ChatsService } from './chats.service';
import {
  AnswerChatQuestionDto,
  ChatEventsQueryDto,
  ChatStreamQueryDto,
  OpenChatDto,
  SendChatMessageDto,
  SetChatModeDto,
} from './dto/chats.dto';

interface AuthRequest extends Request {
  user: { id: string };
}

/** Allowing the AI to act is a person's: no tool or script may. */
function assertPerson(req: Request): void {
  if (!isPersonRequest(req.headers)) throw appError('NEED_PERSON_ONLY');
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
    return this.chats.ask(id, req.user.id, { op: 'open', chatId, ...(project && { project }), ai });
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

  @Post(':chatId/answer')
  answer(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('chatId', ParseUUIDPipe) chatId: string,
    @Req() req: AuthRequest,
    @Body() dto: AnswerChatQuestionDto,
  ) {
    assertPerson(req);
    const { requestId, optionId } = dto;
    return this.chats.ask(id, req.user.id, { op: 'answer', chatId, requestId, optionId });
  }

  @Post(':chatId/mode')
  mode(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('chatId', ParseUUIDPipe) chatId: string,
    @Req() req: AuthRequest,
    @Body() dto: SetChatModeDto,
  ) {
    assertPerson(req);
    return this.chats.ask(id, req.user.id, { op: 'mode', chatId, mode: dto.mode });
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
