import { IsBoolean, IsString } from 'class-validator';

export class InternalMachineRemoteDto {
  @IsString()
  machineToken: string;

  @IsBoolean()
  on: boolean;
}
