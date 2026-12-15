import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { DesignSystemService } from './design-system.service';
import { CreateDesignBoardDto } from './dto/create-design-board.dto';
import { CreateDesignCommentDto } from './dto/create-design-comment.dto';
import { UpdateDesignBoardDto } from './dto/update-design-board.dto';
import { UpdateDesignCommentDto } from './dto/update-design-comment.dto';
import { UpsertDesignSystemDto } from './dto/upsert-design-system.dto';

interface AuthRequest extends Request {
  user: { id: string; username: string };
}

@Controller('organizations/:orgId/projects/:projectId/design-system')
@UseGuards(JwtAuthGuard)
export class DesignSystemController {
  constructor(private readonly service: DesignSystemService) {}

  @Get()
  get(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Req() req: AuthRequest,
  ) {
    return this.service.get(req.user.id, orgId, projectId);
  }

  @Put()
  upsert(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Body() dto: UpsertDesignSystemDto,
    @Req() req: AuthRequest,
  ) {
    return this.service.upsert(req.user.id, orgId, projectId, dto);
  }

  @Get('boards')
  listBoards(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Req() req: AuthRequest,
  ) {
    return this.service.listBoards(req.user.id, orgId, projectId);
  }

  @Post('boards')
  createBoard(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Body() dto: CreateDesignBoardDto,
    @Req() req: AuthRequest,
  ) {
    return this.service.createBoard(req.user.id, orgId, projectId, dto);
  }

  @Get('boards/:boardId')
  getBoard(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('boardId') boardId: string,
    @Req() req: AuthRequest,
  ) {
    return this.service.getBoard(req.user.id, orgId, projectId, boardId);
  }

  @Patch('boards/:boardId')
  updateBoard(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('boardId') boardId: string,
    @Body() dto: UpdateDesignBoardDto,
    @Req() req: AuthRequest,
  ) {
    return this.service.updateBoard(
      req.user.id,
      orgId,
      projectId,
      boardId,
      dto,
    );
  }

  @Delete('boards/:boardId')
  removeBoard(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('boardId') boardId: string,
    @Req() req: AuthRequest,
  ) {
    return this.service.removeBoard(req.user.id, orgId, projectId, boardId);
  }

  @Get('boards/:boardId/revisions')
  listRevisions(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('boardId') boardId: string,
    @Req() req: AuthRequest,
  ) {
    return this.service.listRevisions(req.user.id, orgId, projectId, boardId);
  }

  @Get('boards/:boardId/revisions/:revisionId')
  getRevision(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('boardId') boardId: string,
    @Param('revisionId') revisionId: string,
    @Req() req: AuthRequest,
  ) {
    return this.service.getRevision(
      req.user.id,
      orgId,
      projectId,
      boardId,
      revisionId,
    );
  }

  @Post('boards/:boardId/revisions/:revisionId/restore')
  restoreRevision(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('boardId') boardId: string,
    @Param('revisionId') revisionId: string,
    @Req() req: AuthRequest,
  ) {
    return this.service.restoreRevision(
      req.user.id,
      orgId,
      projectId,
      boardId,
      revisionId,
    );
  }

  @Get('comments')
  listComments(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Query('boardId') boardId: string | undefined,
    @Query('status') status: string | undefined,
    @Req() req: AuthRequest,
  ) {
    return this.service.listComments(
      req.user.id,
      orgId,
      projectId,
      boardId,
      status,
    );
  }

  @Post('boards/:boardId/comments')
  createComment(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('boardId') boardId: string,
    @Body() dto: CreateDesignCommentDto,
    @Req() req: AuthRequest,
  ) {
    return this.service.createComment(
      req.user.id,
      orgId,
      projectId,
      boardId,
      dto,
    );
  }

  @Patch('comments/:commentId')
  updateComment(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('commentId') commentId: string,
    @Body() dto: UpdateDesignCommentDto,
    @Req() req: AuthRequest,
  ) {
    return this.service.updateComment(
      req.user.id,
      orgId,
      projectId,
      commentId,
      dto,
    );
  }
}
