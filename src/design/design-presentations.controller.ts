import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { DesignPresentationLinksService } from './design-presentation-links.service';
import { DesignPresentationsService } from './design-presentations.service';
import {
  CreatePresentationDto,
  CreatePresentationLinkDto,
  UpdatePresentationDto,
} from './dto/presentation.dto';

interface AuthRequest extends Request {
  user: { id: string; username: string };
}

/** Member presentation routes (#arc-1068): JWT plus project membership through DesignService.requireDesign. */
@Controller('organizations/:orgId/projects/:projectId/design/presentations')
@UseGuards(JwtAuthGuard)
export class DesignPresentationsController {
  constructor(
    private readonly service: DesignPresentationsService,
    private readonly links: DesignPresentationLinksService,
  ) {}

  @Get()
  list(@Param('orgId') orgId: string, @Param('projectId') projectId: string, @Req() req: AuthRequest) {
    return this.service.list(req.user.id, orgId, projectId);
  }

  @Post()
  create(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Body() dto: CreatePresentationDto,
    @Req() req: AuthRequest,
  ) {
    return this.service.create(req.user.id, orgId, projectId, dto);
  }

  @Get(':id')
  get(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('id') id: string,
    @Req() req: AuthRequest,
  ) {
    return this.service.get(req.user.id, orgId, projectId, id);
  }

  @Patch(':id')
  update(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('id') id: string,
    @Body() dto: UpdatePresentationDto,
    @Req() req: AuthRequest,
  ) {
    return this.service.update(req.user.id, orgId, projectId, id, dto);
  }

  @Delete(':id')
  remove(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('id') id: string,
    @Req() req: AuthRequest,
  ) {
    return this.service.remove(req.user.id, orgId, projectId, id);
  }

  @Post(':id/build')
  @HttpCode(200)
  build(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('id') id: string,
    @Req() req: AuthRequest,
  ) {
    return this.service.build(req.user.id, orgId, projectId, id);
  }

  @Get(':id/slides/:n')
  async slide(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('id') id: string,
    @Param('n', ParseIntPipe) n: number,
    @Req() req: AuthRequest,
    @Res() res: Response,
  ) {
    await this.service.requireMember(req.user.id, orgId, projectId, id);
    const stream = await this.service.slideStream(id, n);
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'private, no-store');
    stream.pipe(res);
  }

  @Get(':id/pdf')
  async pdf(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('id') id: string,
    @Req() req: AuthRequest,
    @Res() res: Response,
  ) {
    await this.service.requireMember(req.user.id, orgId, projectId, id);
    const stream = await this.service.pdfStream(id);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="presentation.pdf"');
    res.setHeader('Cache-Control', 'private, no-store');
    stream.pipe(res);
  }

  @Get(':id/links')
  listLinks(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('id') id: string,
    @Req() req: AuthRequest,
  ) {
    return this.links.list(req.user.id, orgId, projectId, id);
  }

  @Post(':id/links')
  createLink(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('id') id: string,
    @Body() dto: CreatePresentationLinkDto,
    @Req() req: AuthRequest,
  ) {
    return this.links.create(req.user.id, orgId, projectId, id, dto);
  }

  @Delete(':id/links/:linkId')
  @HttpCode(204)
  async revokeLink(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('id') id: string,
    @Param('linkId') linkId: string,
    @Req() req: AuthRequest,
  ) {
    await this.links.revoke(req.user.id, orgId, projectId, id, linkId);
  }
}
