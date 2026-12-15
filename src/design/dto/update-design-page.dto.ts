import { IsInt, IsOptional, IsString, Min } from 'class-validator';

export class UpdateDesignPageDto {
  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  sort_order?: number;
}
