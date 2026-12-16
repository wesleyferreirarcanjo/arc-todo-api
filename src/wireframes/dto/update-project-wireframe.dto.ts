import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { WIREFRAME_HTML_MAX_CHARS } from '../default-wireframe-html';

export class WireframeEditDto {
  @IsString()
  @MaxLength(WIREFRAME_HTML_MAX_CHARS)
  before: string;

  @IsString()
  @MaxLength(WIREFRAME_HTML_MAX_CHARS)
  after: string;
}

export class UpdateProjectWireframeDto {
  @IsOptional()
  @IsString()
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(WIREFRAME_HTML_MAX_CHARS)
  html?: string;

  @IsOptional()
  @Matches(/^[0-9a-f]{64}$/)
  base_revision?: string;

  @IsOptional()
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => WireframeEditDto)
  edits?: WireframeEditDto[];
}
