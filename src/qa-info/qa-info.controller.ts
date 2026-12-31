import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { ReadTestLoginDto, SaveTestLoginDto } from './dto/test-login.dto';
import { UpdateProjectQaInfoDto } from './dto/update-project-qa-info.dto';
import { QaInfoService } from './qa-info.service';
import { TestLoginsService } from './test-logins.service';

interface AuthRequest extends Request {
  user: { id: string; username: string };
}

@Controller('organizations/:orgId/projects/:projectId/qa-info')
@UseGuards(JwtAuthGuard)
export class QaInfoController {
  constructor(
    private readonly qaInfoService: QaInfoService,
    private readonly testLogins: TestLoginsService,
  ) {}

  @Get()
  get(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Req() req: AuthRequest,
  ) {
    return this.qaInfoService.get(req.user.id, orgId, projectId);
  }

  @Put()
  upsert(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Body() dto: UpdateProjectQaInfoDto,
    @Req() req: AuthRequest,
  ) {
    return this.qaInfoService.upsert(req.user.id, orgId, projectId, dto);
  }
  @Put('logins')
  saveLogin(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Body() dto: SaveTestLoginDto,
    @Req() req: AuthRequest,
  ) {
    return this.testLogins.save(req.user.id, orgId, projectId, dto);
  }

  @Delete('logins/:loginId')
  @HttpCode(204)
  removeLogin(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('loginId') loginId: string,
    @Req() req: AuthRequest,
  ) {
    return this.testLogins.remove(req.user.id, orgId, projectId, loginId);
  }

  @Post('logins/:loginId/read')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  readLogin(
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('loginId') loginId: string,
    @Body() dto: ReadTestLoginDto,
    @Req() req: AuthRequest,
  ) {
    return this.testLogins.read(req.user.id, orgId, projectId, loginId, dto.reason);
  }
}
