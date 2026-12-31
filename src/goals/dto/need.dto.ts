import { IsBoolean, IsIn, IsNotEmpty, IsObject, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import type { NeedKind } from '../goal-view.util';

export class OpenNeedDto {
  @IsIn(['decide', 'approve'])
  kind: NeedKind;

  /** Checked field by field in need.util.ts. */
  @IsObject()
  body: Record<string, unknown>;

  @IsOptional()
  @IsString()
  @MaxLength(130)
  agent?: string;
}

export class AnswerNeedDto {
  @IsOptional()
  @IsString()
  optionId?: string;

  @IsOptional()
  @IsBoolean()
  ok?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(1900)
  note?: string;

  @IsOptional()
  @IsUUID()
  evidenceId?: string;

  /** The build the person saw; needed to answer an approval. */
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  build?: string;
}

export class UpdateRuleDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  text?: string;

  @IsOptional()
  @IsBoolean()
  active?: boolean;
}
