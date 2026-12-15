import { IsOptional, IsString } from 'class-validator';

export class UpsertDesignDto {
  @IsOptional()
  @IsString()
  title?: string;
}
