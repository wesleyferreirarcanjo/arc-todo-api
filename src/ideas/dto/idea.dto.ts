import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { StartTool } from '../../goals/start-text.util';

const trim = (value: unknown) => (typeof value === 'string' ? value.trim() : value);
/** Trimmed, so text of only spaces is refused. */
const Trim = () => Transform(({ value }) => (Array.isArray(value) ? value.map(trim) : trim(value)));

class PointsDto {
  @IsOptional() @Trim() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) @IsNotEmpty({ each: true }) @MaxLength(500, { each: true }) for?: string[];
  @IsOptional() @Trim() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) @IsNotEmpty({ each: true }) @MaxLength(500, { each: true }) against?: string[];
  @IsOptional() @Trim() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) @IsNotEmpty({ each: true }) @MaxLength(500, { each: true }) open?: string[];
}

export class FindingDto {
  /** Only to replace a finding of the idea; new ones get their id from the API. */
  @IsOptional() @IsString() @MaxLength(64) id?: string;
  @Trim() @IsString() @IsNotEmpty() @MaxLength(1000) text: string;
  @IsOptional() @Trim() @IsString() @IsNotEmpty() @MaxLength(200) source_label?: string;
  /** http or https, checked in the service. */
  @IsOptional() @Trim() @IsString() @IsNotEmpty() @MaxLength(2000) source_url?: string;
}

export class CreateIdeaDto {
  @Trim() @IsString() @IsNotEmpty() @MaxLength(200) title: string;
  @IsOptional() @Trim() @IsString() @IsNotEmpty() @MaxLength(2000) summary?: string;
  @IsOptional() @ValidateNested() @Type(() => PointsDto) points?: PointsDto;
  @IsOptional() @IsArray() @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => FindingDto) findings?: FindingDto[];
  /** Checked block by block in discussion-blocks.util.ts. */
  @IsOptional() @IsArray() blocks?: unknown[];
  /** The first turn of the talk. */
  @IsOptional() @Trim() @IsString() @IsNotEmpty() @MaxLength(4000) text?: string;
  @IsOptional() @Trim() @IsString() @IsNotEmpty() @MaxLength(60) agent?: string;
  @IsOptional() @IsIn(['builds', 'doubts']) role?: 'builds' | 'doubts';
}

export class UpdateIdeaDto {
  @IsInt() @Min(1) base_revision: number;
  @IsOptional() @Trim() @IsString() @IsNotEmpty() @MaxLength(200) title?: string;
  @IsOptional() @Trim() @IsString() @IsNotEmpty() @MaxLength(2000) summary?: string;
  @IsOptional() @ValidateNested() @Type(() => PointsDto) points?: PointsDto;
  @IsOptional() @IsArray() @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => FindingDto) findings?: FindingDto[];
  @IsOptional() @IsArray() @ArrayMaxSize(50) @IsString({ each: true }) remove_findings?: string[];
  @IsOptional() @IsArray() blocks?: unknown[];
  @IsOptional() @Trim() @IsString() @IsNotEmpty() @MaxLength(60) agent?: string;
}

export class IdeaTurnDto {
  @Trim() @IsString() @IsNotEmpty() @MaxLength(4000) text: string;
  @IsOptional() @Trim() @IsString() @IsNotEmpty() @MaxLength(60) agent?: string;
  @IsOptional() @IsIn(['builds', 'doubts']) role?: 'builds' | 'doubts';
}

export class CombineIdeasDto {
  /** The first one gives the new idea its page. */
  @IsArray() @ArrayMinSize(2) @ArrayMaxSize(20) @IsUUID(undefined, { each: true }) idea_ids: string[];
  @Trim() @IsString() @IsNotEmpty() @MaxLength(200) title: string;
  @IsOptional() @Trim() @IsString() @IsNotEmpty() @MaxLength(60) agent?: string;
}

export class DeleteIdeaDto {
  @IsOptional() @Trim() @IsString() @IsNotEmpty() @MaxLength(500) reason?: string;
}

export class TalkTextDto {
  @IsIn(['claude_code', 'codex', 'other']) tool: StartTool;
  /** One line. */
  @IsOptional() @Transform(({ value }) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : value))
  @IsString() @IsNotEmpty() @MaxLength(1000) theme?: string;
  /** For a second AI that looks for what is wrong with this idea. */
  @IsOptional() @IsUUID() idea_id?: string;
  /** With `idea_id`: for the AI that answers what the person wrote and chose on it. */
  @IsOptional() @IsBoolean() go_on?: boolean;
}
