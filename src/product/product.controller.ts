import { Body, Controller, Get, Param, Patch, Query, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { UpdateProductDto } from './dto/update-product.dto';
import { ProductQuery, ProductService } from './product.service';

interface AuthRequest extends Request {
  user: { id: string; username: string };
}

@Controller('organizations/:orgId/projects/:projectId/product')
@UseGuards(JwtAuthGuard)
export class ProductController {
  constructor(private readonly service: ProductService) {}

  @Get()
  read(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Query() query: ProductQuery,
    @Req() req: AuthRequest,
  ) {
    return this.service.read(req.user.id, orgId, projectId, query);
  }

  @Patch()
  update(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Body() dto: UpdateProductDto,
    @Req() req: AuthRequest,
  ) {
    return this.service.update(req.user.id, orgId, projectId, dto);
  }
}
