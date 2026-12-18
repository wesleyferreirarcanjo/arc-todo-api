import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { DesignReviewService } from './design-review.service';
import {
  PairDesignReviewDto,
  ProposeDesignReviewDto,
  SaveDesignReviewDto,
  SendDesignReviewRequestDto,
} from './dto/design-review.dto';

interface AuthRequest extends Request {
  user: { id: string; username: string };
}

/** Private review sessions and agent pairing for the Design editor (#arc-1025). */
@Controller('organizations/:orgId/projects/:projectId/design')
@UseGuards(JwtAuthGuard)
export class DesignReviewController {
  constructor(private readonly reviews: DesignReviewService) {}

  @Get('pages/:pageId/review')
  get(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('pageId') pageId: string,
    @Req() req: AuthRequest,
  ) {
    return this.reviews.get(req.user.id, orgId, projectId, pageId);
  }

  @Put('pages/:pageId/review')
  save(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('pageId') pageId: string,
    @Body() dto: SaveDesignReviewDto,
    @Req() req: AuthRequest,
  ) {
    return this.reviews.save(req.user.id, orgId, projectId, pageId, dto);
  }

  @Post('pages/:pageId/review/invite')
  invite(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('pageId') pageId: string,
    @Req() req: AuthRequest,
  ) {
    return this.reviews.invite(req.user.id, orgId, projectId, pageId);
  }

  @Post('pages/:pageId/review/requests')
  sendRequest(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('pageId') pageId: string,
    @Body() dto: SendDesignReviewRequestDto,
    @Req() req: AuthRequest,
  ) {
    return this.reviews.sendRequest(req.user.id, orgId, projectId, pageId, dto);
  }

  @Delete('pages/:pageId/review/pair')
  @HttpCode(204)
  disconnect(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('pageId') pageId: string,
    @Req() req: AuthRequest,
  ) {
    return this.reviews.disconnect(req.user.id, orgId, projectId, pageId);
  }

  @Post('review/pair')
  pair(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Body() dto: PairDesignReviewDto,
    @Req() req: AuthRequest,
  ) {
    return this.reviews.pair(req.user.id, orgId, projectId, dto);
  }

  @Get('review/sessions/:sessionId/requests')
  pull(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('sessionId') sessionId: string,
    @Query('after') after: string | undefined,
    @Req() req: AuthRequest,
  ) {
    return this.reviews.pull(
      req.user.id,
      orgId,
      projectId,
      sessionId,
      Number(after ?? 0),
    );
  }

  @Post('review/sessions/:sessionId/proposals')
  propose(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('sessionId') sessionId: string,
    @Body() dto: ProposeDesignReviewDto,
    @Req() req: AuthRequest,
  ) {
    return this.reviews.propose(req.user.id, orgId, projectId, sessionId, dto);
  }

  @Delete('review/sessions/:sessionId')
  @HttpCode(204)
  agentDisconnect(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('sessionId') sessionId: string,
    @Req() req: AuthRequest,
  ) {
    return this.reviews.agentDisconnect(
      req.user.id,
      orgId,
      projectId,
      sessionId,
    );
  }
}
