import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AddressQueryDto, ListGoalsQueryDto } from './dto/goal.dto';
import { GoalsService } from './goals.service';

interface AuthRequest extends Request {
  user: { id: string; username: string };
}

@Controller('goals')
@UseGuards(JwtAuthGuard)
export class GoalsGlobalController {
  constructor(private readonly goals: GoalsService) {}

  @Get()
  list(@Query() query: ListGoalsQueryDto, @Req() req: AuthRequest) {
    return this.goals.list(req.user.id, query);
  }

  @Get('projects')
  projects(@Req() req: AuthRequest) {
    return this.goals.projectStates(req.user.id);
  }

  @Get('address')
  address(@Query() query: AddressQueryDto, @Req() req: AuthRequest) {
    return this.goals.address(req.user.id, query.card);
  }

  @Get('summary')
  summary(@Req() req: AuthRequest) {
    return this.goals.summary(req.user.id);
  }
}
