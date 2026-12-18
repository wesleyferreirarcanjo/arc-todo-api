import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';

export class PresentationSlideDto {
  @IsUUID()
  page_id: string;

  /** Omitted → the page's widest top-level board. */
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  board_id?: string;

  @IsOptional()
  @IsString()
  @MaxLength(280)
  caption?: string;
}

export class CreatePresentationDto {
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  title: string;
}

export class UpdatePresentationDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  title?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(60)
  @ValidateNested({ each: true })
  @Type(() => PresentationSlideDto)
  slides?: PresentationSlideDto[];
}
