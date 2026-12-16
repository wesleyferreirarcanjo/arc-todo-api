import { IsArray, IsInt, Min } from 'class-validator';

/** Record shapes are checked by planProductPatch so one error names the bad field. */
export class UpdateProductDto {
  @IsInt()
  @Min(0)
  base_revision: number;

  @IsArray()
  upserts: unknown[];
}
