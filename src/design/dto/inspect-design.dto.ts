import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { DESIGN_RENDER_MAX_W } from '../design-render.util';

export const INSPECT_STATES = ['default', 'hover', 'focus', 'press', 'selected', 'expanded', 'menu'] as const;

export class InspectStateDto {
  @IsIn(INSPECT_STATES)
  kind: (typeof INSPECT_STATES)[number];

  @IsOptional()
  @IsString()
  @MaxLength(400)
  node_id?: string;
}

export class InspectRegionDto {
  @IsNumber() x: number;
  @IsNumber() y: number;
  @IsNumber() @Min(1) w: number;
  @IsNumber() @Min(1) h: number;
}

/** Read contract shared by saved and live sources; reads never write the document. */
export class InspectDesignDto {
  @IsOptional()
  @IsIn(['saved', 'live'])
  source?: 'saved' | 'live';

  @IsString()
  @MaxLength(400)
  board_id: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(DESIGN_RENDER_MAX_W)
  width?: number;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  variant?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => InspectStateDto)
  state?: InspectStateDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => InspectRegionDto)
  region?: InspectRegionDto;

  /** Revision from an earlier read; only the changed area comes back. */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  since?: string;

  /** false: geometry and findings only. */
  @IsOptional()
  @IsBoolean()
  image?: boolean;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  node_ids?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(200)
  session_id?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  draft_revision?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  time_ms?: number;
}
