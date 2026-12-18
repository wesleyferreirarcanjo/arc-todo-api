import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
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

export class CreatePresentationLinkDto {
  /** 1..30, default 7 (#arc-1069). */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(30)
  expires_in_days?: number;

  @IsOptional()
  @IsBoolean()
  allow_pdf?: boolean;
}

export class UnlockPresentationDto {
  @IsString()
  @MaxLength(64)
  password: string;
}
