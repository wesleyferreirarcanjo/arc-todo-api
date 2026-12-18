import {
  IsArray,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import type { DesignOp } from '../design-ops.util';
import {
  AGENT_MESSAGE_MAX,
  type ReviewAgentState,
  type ReviewOutcomeKind,
} from '../design-review.util';

export class SaveDesignReviewDto {
  @IsObject()
  state: Record<string, unknown>;

  @IsInt()
  @Min(0)
  base_revision: number;
}

export class SendDesignReviewRequestDto {
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  request_id: string;

  @IsObject()
  context: Record<string, unknown>;
}

export class PairDesignReviewDto {
  @IsString()
  @MinLength(8)
  @MaxLength(20)
  code: string;

  @IsString()
  @MinLength(1)
  @MaxLength(80)
  agent_name: string;
}

export class ProposeDesignReviewDto {
  @IsOptional()
  @IsUUID()
  proposal_id?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  request_id?: string;

  /** Target page; defaults to the page of request_id (#arc-1061). */
  @IsOptional()
  @IsUUID()
  page_id?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(80)
  label: string;

  @IsInt()
  @Min(1)
  base_version: number;

  @IsArray()
  ops: DesignOp[];
}

export class DesignReviewOutcomeDto {
  @IsUUID()
  proposal_id: string;

  @IsIn(['accepted', 'rejected'])
  kind: ReviewOutcomeKind;
}

export class DesignReviewStatusDto {
  @IsIn(['working', 'idle'])
  state: ReviewAgentState;

  @IsOptional()
  @IsString()
  @MaxLength(AGENT_MESSAGE_MAX)
  message?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  request_id?: string;
}
