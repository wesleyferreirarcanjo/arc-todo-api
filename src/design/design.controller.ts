import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { DesignOrganizationDto, DesignPageQuery } from './dto/design-organization.dto';
import { FileInterceptor } from '@nestjs/platform-express';
import { Request, Response } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { DesignCommentsService } from './design-comments.service';
import { DesignRenderService } from './design-render.service';
import { DesignVersionsService } from './design-versions.service';
import { DesignService } from './design.service';
import {
  ApplyDesignOpsDto,
  CreateDesignCommentDto,
  CreateDesignVersionDto,
  MarkDesignPageSeenDto,
  PatchDesignCommentDto,
  ReplyDesignCommentDto,
  RestoreDesignVersionDto,
  SetDesignReviewStatusDto,
  UploadBase64Dto,
  UploadDesignFontDto,
} from './dto/design-extras.dto';
import { CreateDesignPageDto } from './dto/create-design-page.dto';
import { InspectDesignDto } from './dto/inspect-design.dto';
import { SaveDesignDocDto } from './dto/save-design-doc.dto';
import { UpdateDesignComponentDto } from './dto/update-design-component.dto';
import { UpdateDesignPageDto } from './dto/update-design-page.dto';
import { UpsertDesignDto } from './dto/upsert-design.dto';

interface AuthRequest extends Request {
  user: { id: string; username: string };
}

@Controller('organizations/:orgId/projects/:projectId/design')
@UseGuards(JwtAuthGuard)
export class DesignController {
  constructor(
    private readonly service: DesignService,
    private readonly comments: DesignCommentsService,
    private readonly versions: DesignVersionsService,
    private readonly render: DesignRenderService,
  ) {}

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
    @Body() dto: UpsertDesignDto,
    @Req() req: AuthRequest,
  ) {
    return this.service.upsert(req.user.id, orgId, projectId, dto);
  }

  @Get('look')
  look(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Req() req: AuthRequest,
  ) {
    return this.service.look(req.user.id, orgId, projectId);
  }

  @Get('organization')
  organization(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Req() req: AuthRequest,
  ) {
    return this.service.organization(req.user.id, orgId, projectId);
  }

  @Post('organization')
  changeOrganization(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Body() dto: DesignOrganizationDto,
    @Req() req: AuthRequest,
  ) {
    return this.service.organization(req.user.id, orgId, projectId, dto);
  }

  @Get('pages')
  listPages(
    @Query() query: DesignPageQuery,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Req() req: AuthRequest,
  ) {
    return this.service.listPages(req.user.id, orgId, projectId, query);
  }

  @Post('pages')
  createPage(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Body() dto: CreateDesignPageDto,
    @Req() req: AuthRequest,
  ) {
    return this.service.createPage(req.user.id, orgId, projectId, dto);
  }

  @Get('pages/:pageId')
  getPage(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('pageId') pageId: string,
    @Req() req: AuthRequest,
  ) {
    return this.service.getPage(req.user.id, orgId, projectId, pageId);
  }

  @Get('pages/:pageId/outline')
  outline(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('pageId') pageId: string,
    @Query('boardId') boardId: string | undefined,
    @Query('depth') depth: string | undefined,
    @Req() req: AuthRequest,
  ) {
    const levels = depth === undefined ? undefined : Number.parseInt(depth, 10);
    if (levels !== undefined && !(levels >= 0 && levels <= 64)) {
      throw new BadRequestException('depth must be 0 to 64.');
    }
    return this.render.outline(req.user.id, orgId, projectId, pageId, boardId, levels);
  }

  @Post('pages/:pageId/inspect')
  @HttpCode(200)
  inspect(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('pageId') pageId: string,
    @Body() dto: InspectDesignDto,
    @Req() req: AuthRequest,
  ) {
    return this.render.inspect(req.user.id, orgId, projectId, pageId, dto);
  }

  @Patch('pages/:pageId')
  updatePage(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('pageId') pageId: string,
    @Body() dto: UpdateDesignPageDto,
    @Req() req: AuthRequest,
  ) {
    return this.service.updatePage(req.user.id, orgId, projectId, pageId, dto);
  }

  @Delete('pages/:pageId')
  removePage(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('pageId') pageId: string,
    @Req() req: AuthRequest,
  ) {
    return this.service.removePage(req.user.id, orgId, projectId, pageId);
  }

  @Put('pages/:pageId/doc')
  saveDoc(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('pageId') pageId: string,
    @Body() dto: SaveDesignDocDto,
    @Req() req: AuthRequest,
  ) {
    return this.service.saveDoc(req.user.id, orgId, projectId, pageId, dto);
  }

  @Get('components')
  listComponents(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Req() req: AuthRequest,
    @Query('include') include?: string,
    @Query('ids') ids?: string,
  ) {
    return this.service.listComponents(
      req.user.id,
      orgId,
      projectId,
      include,
      ids,
    );
  }

  @Patch('components/:componentId')
  updateComponent(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('componentId') componentId: string,
    @Body() dto: UpdateDesignComponentDto,
    @Req() req: AuthRequest,
  ) {
    return this.service.updateComponent(
      req.user.id,
      orgId,
      projectId,
      componentId,
      dto,
    );
  }

  @Post('pages/:pageId/ops')
  applyOps(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('pageId') pageId: string,
    @Body() dto: ApplyDesignOpsDto,
    @Req() req: AuthRequest,
  ) {
    return this.service.applyOps(req.user.id, orgId, projectId, pageId, dto);
  }

  @Post('pages/:pageId/seen')
  @HttpCode(200)
  markSeen(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('pageId') pageId: string,
    @Body() dto: MarkDesignPageSeenDto,
    @Req() req: AuthRequest,
  ) {
    return this.service.markSeen(req.user.id, orgId, projectId, pageId, dto);
  }

  @Patch('pages/:pageId/review-status')
  setReviewStatus(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('pageId') pageId: string,
    @Body() dto: SetDesignReviewStatusDto,
    @Req() req: AuthRequest,
  ) {
    return this.service.setReviewStatus(req.user.id, orgId, projectId, pageId, dto);
  }

  @Post('assets/base64')
  uploadAssetBase64(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Body() dto: UploadBase64Dto,
    @Req() req: AuthRequest,
  ) {
    return this.service.uploadAssetBase64(req.user.id, orgId, projectId, dto);
  }

  @Post('fonts')
  uploadFont(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Body() dto: UploadDesignFontDto,
    @Req() req: AuthRequest,
  ) {
    return this.service.uploadFont(req.user.id, orgId, projectId, dto);
  }

  @Get('comments')
  listComments(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Query('pageId') pageId: string | undefined,
    @Query('status') status: string | undefined,
    @Req() req: AuthRequest,
  ) {
    return this.comments.list(req.user.id, orgId, projectId, pageId, status);
  }

  @Post('comments')
  createComment(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Body() dto: CreateDesignCommentDto,
    @Req() req: AuthRequest,
  ) {
    return this.comments.create(req.user.id, orgId, projectId, dto);
  }

  @Post('comments/:commentId/replies')
  replyComment(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('commentId') commentId: string,
    @Body() dto: ReplyDesignCommentDto,
    @Req() req: AuthRequest,
  ) {
    return this.comments.reply(req.user.id, orgId, projectId, commentId, dto);
  }

  @Patch('comments/:commentId')
  patchComment(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('commentId') commentId: string,
    @Body() dto: PatchDesignCommentDto,
    @Req() req: AuthRequest,
  ) {
    return this.comments.patch(req.user.id, orgId, projectId, commentId, dto);
  }

  @Get('pages/:pageId/versions')
  listVersions(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('pageId') pageId: string,
    @Req() req: AuthRequest,
  ) {
    return this.versions.list(req.user.id, orgId, projectId, pageId);
  }

  @Post('pages/:pageId/versions')
  createVersion(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('pageId') pageId: string,
    @Body() dto: CreateDesignVersionDto,
    @Req() req: AuthRequest,
  ) {
    return this.versions.create(req.user.id, orgId, projectId, pageId, dto);
  }

  @Get('pages/:pageId/versions/:versionId')
  getVersion(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('pageId') pageId: string,
    @Param('versionId') versionId: string,
    @Req() req: AuthRequest,
  ) {
    return this.versions.get(req.user.id, orgId, projectId, pageId, versionId);
  }

  @Post('pages/:pageId/versions/:versionId/restore')
  restoreVersion(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('pageId') pageId: string,
    @Param('versionId') versionId: string,
    @Body() dto: RestoreDesignVersionDto,
    @Req() req: AuthRequest,
  ) {
    return this.versions.restore(
      req.user.id,
      orgId,
      projectId,
      pageId,
      versionId,
      dto,
    );
  }

  @Post('assets')
  @UseInterceptors(FileInterceptor('file'))
  uploadAsset(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Req() req: AuthRequest,
  ) {
    return this.service.uploadAsset(req.user.id, orgId, projectId, file);
  }

  @Get('assets/:assetId')
  async getAsset(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('assetId') assetId: string,
    @Req() req: AuthRequest,
    @Res() res: Response,
  ) {
    await this.service.streamAsset(req.user.id, orgId, projectId, assetId, res);
  }
}
