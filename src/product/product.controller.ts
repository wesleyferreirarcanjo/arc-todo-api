import { Body, Controller, Delete, Get, Param, Patch, Query, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { UpdateProductDto } from './dto/update-product.dto';
import { ProductQuery, ProductService } from './product.service';

interface AuthRequest extends Request {
  user: { id: string; username: string };
}

@Controller('organizations/:orgId/projects/:projectId/products')
@UseGuards(JwtAuthGuard)
export class ProductController {
  constructor(private readonly service: ProductService) {}

  @Get()
  list(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Req() req: AuthRequest,
  ) {
    return this.service.listMaps(req.user.id, orgId, projectId);
  }

  @Get(':mapId')
  read(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('mapId') mapId: string,
    @Query() query: ProductQuery,
    @Req() req: AuthRequest,
  ) {
    return this.service.read(req.user.id, orgId, projectId, mapId, query);
  }

  @Patch(':mapId')
  update(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('mapId') mapId: string,
    @Body() dto: UpdateProductDto,
    @Req() req: AuthRequest,
  ) {
    return this.service.update(req.user.id, orgId, projectId, mapId, dto);
  }

  @Delete(':mapId')
  remove(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('mapId') mapId: string,
    @Req() req: AuthRequest,
  ) {
    return this.service.removeMap(req.user.id, orgId, projectId, mapId);
  }
}
