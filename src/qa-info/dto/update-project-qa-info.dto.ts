import { IsArray, IsBoolean, IsOptional, IsString } from 'class-validator';

export class UpdateProjectQaInfoDto {
  @IsOptional()
  @IsArray()
  environments?: unknown[];

  @IsOptional()
  @IsArray()
  users?: unknown[];

  @IsOptional()
  @IsArray()
  fakes?: unknown[];

  @IsOptional()
  @IsString()
  notes?: string | null;

  @IsOptional()
  @IsBoolean()
  liveErrors?: boolean;
}
