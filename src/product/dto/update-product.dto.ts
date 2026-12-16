import { IsArray, IsInt, IsOptional, IsString, MaxLength, Min } from 'class-validator';

/** Record shapes are checked by planProductPatch so one error names the bad field. */
export class UpdateProductDto {
  @IsInt()
  @Min(0)
  base_revision: number;

  /** Required to create a map; changes the display name of an existing one. */
  @IsOptional()
  @IsString()
  @MaxLength(80)
  name?: string;

  @IsOptional()
  @IsArray()
  upserts?: unknown[];
}
