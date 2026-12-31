import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsDefined,
  IsIn,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  ValidateNested,
} from 'class-validator';
import type { GoalStage, Place, Size } from '../goal-stage.util';
import { TIP_KINDS, type TipKind } from '../goal-tip.entity';
import { PLACES, SIZES, STAGES } from './goal.dto';

const MAX_ROWS = 1000;
/** "new" is not a suggestion: it is where unsorted items already are. */
const SUGGESTED: Place[] = ['next', 'later', 'dropped'];

export class SuggestionDto {
  @IsIn(PLACES)
  place: Place;

  @IsIn(SIZES)
  size: Size;

  @IsOptional()
  @IsUUID()
  systemId?: string;

  @IsOptional()
  @IsUUID()
  featureId?: string;

  @IsString()
  why: string;
}

/** A goal as it was before a change, plus what Undo has to take back. */
export class BeforeDto {
  @IsUUID()
  id: string;

  @IsIn(STAGES)
  stage: GoalStage;

  @IsOptional()
  @IsIn(PLACES)
  place: Place | null;

  @IsOptional()
  @IsIn(SIZES)
  size: Size | null;

  @IsOptional()
  @IsNumber()
  position: number | null;

  @IsOptional()
  @IsUUID()
  systemId: string | null;

  /** The version the change left behind, not the one before it. */
  @IsDateString()
  updatedAt: string;

  @IsOptional()
  @IsUUID()
  featureId?: string | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => SuggestionDto)
  suggestion?: SuggestionDto | null;

  @IsOptional()
  @IsBoolean()
  created?: boolean;

  @IsOptional()
  @IsUUID()
  lineId?: string;

  @IsOptional()
  @IsUUID()
  noteId?: string;

  @IsOptional()
  @IsUUID()
  commentId?: string;

  @IsOptional()
  @IsUUID()
  tipId?: string;
}

export class BulkGoalsDto {
  @IsArray()
  @ArrayMaxSize(MAX_ROWS)
  @IsUUID(undefined, { each: true })
  ids: string[];

  /** Checked by parseAction. */
  @IsDefined()
  action: unknown;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_ROWS)
  @ValidateNested({ each: true })
  @Type(() => BeforeDto)
  rows?: BeforeDto[];
}

export class SortItemDto {
  @IsUUID()
  goalId: string;

  @IsOptional()
  @IsUUID()
  systemId?: string;

  @IsOptional()
  @IsUUID()
  featureId?: string;

  @IsIn(SIZES)
  size: Size;

  @IsIn(SUGGESTED)
  place: Place;

  @IsString()
  why: string;
}

export class SortTipDto {
  @IsIn(TIP_KINDS)
  kind: TipKind;

  @IsArray()
  @ArrayMinSize(1)
  @IsUUID(undefined, { each: true })
  goalIds: string[];

  @IsString()
  @IsNotEmpty()
  ask: string;

  @IsString()
  why: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  parts?: string[];
}

export class SortBacklogDto {
  @IsArray()
  @ArrayMaxSize(MAX_ROWS)
  @ValidateNested({ each: true })
  @Type(() => SortItemDto)
  items: SortItemDto[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_ROWS)
  @ValidateNested({ each: true })
  @Type(() => SortTipDto)
  tips?: SortTipDto[];
}
