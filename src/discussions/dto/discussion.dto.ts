import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
} from 'class-validator';

export class CreateDiscussionDto {
  @IsString() @MaxLength(200) title: string;
  /** Checked block by block in discussion-blocks.util.ts. */
  @IsArray() blocks: unknown[];
  @IsOptional() @IsArray() @ArrayMaxSize(100) @IsString({ each: true }) goal_ids?: string[];
  /** System id or name. */
  @IsOptional() @IsString() @MaxLength(200) system?: string;
  /** Ideas of the project this page asks about. */
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsUUID(undefined, { each: true }) idea_ids?: string[];
  /** Any page of a discussion: the new one becomes its next page. Goals, system and ideas come along unless given. */
  @IsOptional() @IsUUID() follows?: string;
}

export class UpdateDiscussionDto {
  @IsInt() @Min(1) base_revision: number;
  @IsOptional() @IsString() @MaxLength(200) title?: string;
  @IsOptional() @IsArray() blocks?: unknown[];
  @IsOptional() @IsArray() @ArrayMaxSize(100) @IsString({ each: true }) goal_ids?: string[];
  @IsOptional() @IsString() @MaxLength(200) system?: string;
  /** Replaces the ideas linked to this page. */
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsUUID(undefined, { each: true }) idea_ids?: string[];
}
