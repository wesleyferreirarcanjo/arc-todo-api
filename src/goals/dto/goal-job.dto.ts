import { Type } from 'class-transformer';
import {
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
import { ProofDto } from './goal.dto';

export const RUN_STATES = ['working', 'waiting', 'needs_you', 'stuck', 'done'] as const;
export type RunState = (typeof RUN_STATES)[number];

export class TakeJobDto {
  @IsString() @IsNotEmpty() @MaxLength(200) mcp_session_id: string;
  @IsString() @IsNotEmpty() @MaxLength(120) agent_name: string;
  @IsOptional() @IsString() @MaxLength(60) agent_label?: string;
  @IsOptional() @IsUUID() job_id?: string;
  @IsOptional() @IsBoolean() check?: boolean;
}

export class JobProofDto extends ProofDto {
  @IsUUID() line_id: string;
}

export class HandoffNoteDto {
  @IsString() @MaxLength(1000) done: string;
  @IsString() @MaxLength(1000) next: string;
  @IsOptional() @IsString() @MaxLength(1000) decided?: string;
  @IsOptional() @IsString() @MaxLength(1000) avoid?: string;
  @IsOptional() @IsString() @MaxLength(1000) code?: string;
}

export class ReportJobDto {
  /** The job from `take`; the goal's own id for the second check. */
  @IsUUID() job_id: string;
  @IsUUID() run_id: string;
  @IsIn(RUN_STATES) state: RunState;
  @IsOptional() @IsString() @MaxLength(500) step?: string;
  @IsOptional() @IsInt() @Min(0) step_at?: number;
  @IsOptional() @IsArray() @IsString({ each: true }) steps?: string[];
  @IsOptional() @IsString() @MaxLength(1000) reason?: string;
  @IsOptional() @ValidateNested() @Type(() => JobProofDto) proof?: JobProofDto;
  @IsOptional() @ValidateNested() @Type(() => HandoffNoteDto) note?: HandoffNoteDto;
  @IsOptional() @IsString() @MaxLength(200) commit?: string;
}
