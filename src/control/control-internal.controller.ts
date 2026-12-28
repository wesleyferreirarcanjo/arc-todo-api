import { BadRequestException, Body, Controller, Post, UseGuards, ValidationPipe } from '@nestjs/common';
import { ControlInternalGuard } from './control-internal.guard';
import { ControlService } from './control.service';
import { InternalMachineAuthenticateDto } from './dto/internal-machine-authenticate.dto';
import { InternalMachineRemoteDto } from './dto/internal-machine-remote.dto';
import { InternalSessionCloseDto } from './dto/internal-session-close.dto';
import { InternalSessionOpenDto } from './dto/internal-session-open.dto';
import { InternalSessionTouchDto } from './dto/internal-session-touch.dto';
import { InternalToolCallDto } from './dto/internal-tool-call.dto';
import { UsageUploadDto } from './dto/usage-upload.dto';
import { windowsUsage } from './dto/windows-usage.dto';

/**
 * Windows alias onto the shared device model (`kind=windows`). Session,
 * audit, and authenticate stay on these paths so the relay does not move
 * to `/internal/devices/*`. Bearer `ARC_CONTROL_INTERNAL_TOKEN`, never a
 * user JWT.
 */
@Controller('internal/control')
@UseGuards(ControlInternalGuard)
export class ControlInternalController {
  constructor(private readonly control: ControlService) {}

  @Post('machines/authenticate')
  authenticate(@Body() dto: InternalMachineAuthenticateDto) {
    return this.control.authenticateMachine(dto);
  }

  @Post('machines/remote')
  setRemote(@Body() dto: InternalMachineRemoteDto) {
    return this.control.setRemoteFromMachine(dto.machineToken, dto.on);
  }

  @Post('sessions/open')
  openSession(@Body() dto: InternalSessionOpenDto) {
    return this.control.openSession(dto);
  }

  @Post('sessions/touch')
  touchSession(@Body() dto: InternalSessionTouchDto) {
    return this.control.touchSession(dto);
  }

  @Post('sessions/close')
  closeSession(@Body() dto: InternalSessionCloseDto) {
    return this.control.closeSession(dto);
  }

  @Post('tool-calls')
  recordToolCall(@Body() dto: InternalToolCallDto) {
    return this.control.recordToolCall(dto);
  }

  @Post('usage')
  async recordUsage(@Body() dto: Record<string, unknown>) {
    if (!dto || typeof dto !== 'object' || Array.isArray(dto)) throw new BadRequestException();
    if (dto.source === 'arc-windows' || 'machineId' in dto) {
      return this.control.recordWindowsUsage(windowsUsage(dto));
    }
    const legacy = await new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true })
      .transform(dto, { type: 'body', metatype: UsageUploadDto });
    return this.control.recordUsageInternal(legacy);
  }
}
