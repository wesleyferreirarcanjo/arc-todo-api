import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DevicesModule } from '../devices/devices.module';
import { GoalsModule } from '../goals/goals.module';
import { UsersModule } from '../users/users.module';
import { ControlInternalController } from './control-internal.controller';
import { ControlInternalGuard } from './control-internal.guard';
import { ControlSession } from './control-session.entity';
import { ControlToolCall } from './control-tool-call.entity';
import { ChatsController } from './chats.controller';
import { ChatsService } from './chats.service';
import { ControlController } from './control.controller';
import { ControlService } from './control.service';
import { MachineConnectController } from './machine-connect.controller';
import { MachineConnectSession } from './machine-connect-session.entity';
import { MachineGoalsController } from './machine-goals.controller';
import { Machine } from './machine.entity';
import { TokenUsage } from './token-usage.entity';

@Module({
  imports: [
    UsersModule,
    DevicesModule,
    GoalsModule,
    TypeOrmModule.forFeature([
      Machine,
      MachineConnectSession,
      ControlSession,
      ControlToolCall,
      TokenUsage,
    ]),
  ],
  controllers: [
    ControlController,
    ChatsController,
    ControlInternalController,
    MachineConnectController,
    MachineGoalsController,
  ],
  providers: [ControlService, ChatsService, ControlInternalGuard],
})
export class ControlModule {}
