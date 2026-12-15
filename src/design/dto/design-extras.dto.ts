import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import type { DesignOp } from '../design-ops.util';

export class ApplyDesignOpsDto {
  @IsInt()
  @Min(1)
  base_version: number;

  @IsArray()
  ops: DesignOp[];
}

export class UploadBase64Dto {
  @IsString()
  filename: string;

  @IsString()
  mime: string;

  @IsString()
  @MinLength(4)
  data_base64: string;
}

export class CreateDesignCommentDto {
  @IsUUID()
  page_id: string;

  @IsOptional()
  @IsString()
  board_id?: string | null;

  @Type(() => Number)
  @IsNumber()
  x: number;

  @Type(() => Number)
  @IsNumber()
  y: number;

  @IsString()
  @MinLength(1)
  @MaxLength(4000)
  body: string;
}

export class ReplyDesignCommentDto {
  @IsString()
  @MinLength(1)
  @MaxLength(4000)
  body: string;
}

export class PatchDesignCommentDto {
  @IsOptional()
  @IsIn(['open', 'resolved'])
  status?: 'open' | 'resolved';

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(4000)
  body?: string;
}

export class CreateDesignVersionDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  name?: string;

  @IsBoolean()
  auto: boolean;
}

export class RestoreDesignVersionDto {
  @IsInt()
  @Min(1)
  base_version: number;
}

