import { IsInt, IsObject, Min } from 'class-validator';

export class SaveDesignDocDto {
  @IsObject()
  doc: Record<string, unknown>;

  @IsInt()
  @Min(1)
  base_version: number;
}
