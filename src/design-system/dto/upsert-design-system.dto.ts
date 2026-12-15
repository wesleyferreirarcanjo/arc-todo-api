import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsOptional,
  IsString,
} from 'class-validator';

export class UpsertDesignSystemDto {
  @IsOptional()
  @IsString()
  title?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(8)
  @IsInt({ each: true })
  breakpoints?: number[];

  @IsOptional()
  @IsString()
  tokens_css?: string;

  @IsOptional()
  @IsString()
  base_css?: string;
}
