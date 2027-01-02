import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  Equals,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import type { GoalStage, Place, Size } from '../goal-stage.util';

export const STAGES: GoalStage[] = ['backlog', 'discuss', 'ready', 'running', 'done'];
export const PLACES: Place[] = ['new', 'next', 'later', 'dropped'];
export const SIZES: Size[] = ['small', 'medium', 'large'];
export const KINDS = ['goal', 'bug', 'module', 'feature', 'improvement', 'design', 'rewrite', 'upkeep'] as const;
/** `goal` means no kind yet. */
export type GoalKind = (typeof KINDS)[number];

/** May be left out, but never null. */
const Given = () => ValidateIf((_, value) => value !== undefined);

export class GoalJobDto {
  @IsString()
  @IsNotEmpty()
  title: string;

  @Given()
  @IsArray()
  @IsString({ each: true })
  steps?: string[];

  /** Steps of the same goal it waits for: title, number or id. */
  @Given()
  @IsArray()
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  after?: string[];

  /** The parts it changes; two held steps never share one. */
  @Given()
  @IsArray()
  @IsString({ each: true })
  touches?: string[];

  /** Ids of the written rules it will change. */
  @Given()
  @IsArray()
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  rules?: string[];
}

export class AgreementPointDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(300)
  text: string;

  /** `person`, `lead`, or a step of the goal by title, number or id. */
  @Given()
  @IsString()
  @IsNotEmpty()
  owner?: string;
}

export class SaveGoalDto {
  @Given()
  @IsUUID()
  id?: string;

  @Given()
  @IsString()
  @IsNotEmpty()
  title?: string;

  @Given()
  @IsString()
  objective?: string;

  /** Sent by the MCP server for a goal an agent creates. Read on create only. */
  @Given()
  @IsIn(['person', 'ai'])
  addedBy?: 'person' | 'ai';

  @Given()
  @IsIn(KINDS)
  kind?: GoalKind;

  @IsOptional()
  @IsUUID()
  systemId?: string | null;

  @IsOptional()
  @IsUUID()
  featureId?: string | null;

  @IsOptional()
  @IsIn(PLACES)
  place?: Place | null;

  @IsOptional()
  @IsIn(SIZES)
  size?: Size | null;

  /** Agents planned to work on it at once. */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  agents?: number | null;

  @Given()
  @IsIn(STAGES)
  stage?: GoalStage;

  @Given()
  @IsArray()
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  lines?: string[];

  @Given()
  @IsArray()
  @IsString({ each: true })
  limits?: string[];

  @Given()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => GoalJobDto)
  jobs?: GoalJobDto[];

  /** Replaces the whole list. */
  @Given()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => AgreementPointDto)
  agreement?: AgreementPointDto[];

  @Given()
  @IsArray()
  @IsUUID(undefined, { each: true })
  after?: string[];

  @Given()
  @IsArray()
  @IsString({ each: true })
  touches?: string[];
}

export class UpdateGoalDto extends SaveGoalDto {
  /** Only "carry on": stopping goes through the agent's run. */
  @Given()
  @Equals(false)
  stopped?: false;
}

export class SaveGoalsDto {
  // The upper limit is checked in the service, which answers with its own code.
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => SaveGoalDto)
  items: SaveGoalDto[];
}

export class ProofDto {
  @IsString()
  @IsNotEmpty()
  text: string;

  @Given()
  @IsString()
  url?: string;

  @Given()
  @IsUUID()
  evidenceId?: string;
}

export class UpdateLineDto {
  @Given()
  @IsString()
  @IsNotEmpty()
  text?: string;

  @Given()
  @IsBoolean()
  done?: boolean;

  /** `by` is set by the API, never by the caller. */
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => ProofDto)
  proof?: ProofDto | null;
}

export class SwitchGoalsDto {
  @IsBoolean()
  on: boolean;
}

export class AddressQueryDto {
  /** A card's id or number. */
  @IsString()
  card: string;
}

export class ListGoalsQueryDto {
  /** Only the goals the weekly cycle took off the wall. */
  @Given()
  @IsIn(['true'])
  archived?: 'true';

  @Given()
  @IsUUID()
  projectId?: string;

  @Given()
  @IsUUID()
  systemId?: string;

  @Given()
  @IsIn(STAGES)
  stage?: GoalStage;

  @Given()
  @IsIn(PLACES)
  place?: Place;

  @Given()
  @IsIn(KINDS)
  kind?: GoalKind;

  @Given()
  @IsString()
  q?: string;

  @Given()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  cursor?: number;

  @Given()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}

export class CreateSystemDto {
  @IsString()
  @IsNotEmpty()
  name: string;

  /** Makes the row a feature of this system. */
  @IsOptional()
  @IsUUID()
  parentId?: string | null;

  @IsOptional()
  @IsString()
  about?: string | null;

  @Given()
  @IsBoolean()
  shared?: boolean;

  @Given()
  @IsInt()
  sortOrder?: number;
}

export class UpdateSystemDto {
  @Given()
  @IsString()
  @IsNotEmpty()
  name?: string;

  @IsOptional()
  @IsString()
  about?: string | null;

  @Given()
  @IsBoolean()
  shared?: boolean;

  @Given()
  @IsInt()
  sortOrder?: number;
}
