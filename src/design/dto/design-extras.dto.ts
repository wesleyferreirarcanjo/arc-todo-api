import { Transform, Type } from 'class-transformer';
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
import { REVIEW_STATUSES, type ReviewStatus } from '../design-reviewer.util';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class ApplyDesignOpsDto {
  @IsInt()
  @Min(1)
  base_version: number;

  @IsArray()
  ops: DesignOp[];

  /** The agent's product name, e.g. "Claude Code". */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  agent_name?: string;

  /** The Arc Todo task id the agent is working on, e.g. "#arc-1055". */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  task_ref?: string;
}

export class MarkDesignPageSeenDto {
  @IsInt()
  @Min(0)
  version: number;
}

export class SetDesignReviewStatusDto {
  @IsIn(REVIEW_STATUSES)
  status: ReviewStatus;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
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

export class UploadDesignFontDto {
  @IsString()
  family: string;

  /** One weight, or the range of a variable font: `100 900`. */
  @IsOptional()
  @IsString()
  weight?: string;

  @IsOptional()
  @IsString()
  style?: string;

  @IsOptional()
  @IsString()
  unicode_range?: string;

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

