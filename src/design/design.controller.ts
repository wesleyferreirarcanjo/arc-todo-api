import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Req,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Request, Response } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { DesignService } from './design.service';
import { CreateDesignPageDto } from './dto/create-design-page.dto';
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
  constructor(private readonly service: DesignService) {}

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

  @Get('pages')
  listPages(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Req() req: AuthRequest,
  ) {
    return this.service.listPages(req.user.id, orgId, projectId);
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
  ) {
    return this.service.listComponents(req.user.id, orgId, projectId);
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
