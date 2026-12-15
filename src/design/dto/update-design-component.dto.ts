import { IsOptional, IsString } from 'class-validator';

export class UpdateDesignComponentDto {
  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsString()
  path?: string;
}
