import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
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
  ValidateIf,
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

export const LEARNED_OPS = ['add', 'change', 'remove'] as const;

/** A field that `needed` demands is checked even when left out. */
const Text = (needed: (note: LearnedDto) => boolean = () => true): PropertyDecorator => (target, key) => {
  ValidateIf((note, value) => value !== undefined || needed(note))(target, key);
  IsString()(target, key as string);
  IsNotEmpty()(target, key as string);
  MaxLength(1000)(target, key as string);
};

/** A fact about the project's written rules, which another agent must check. */
export class LearnedDto {
  @IsIn(LEARNED_OPS) op: (typeof LEARNED_OPS)[number];
  @Text((note) => note.op !== 'add') rule?: string;
  @Text((note) => note.op === 'add') page?: string;
  @Text((note) => note.op === 'add') code?: string;
  @Text((note) => note.op !== 'add') before?: string;
  @Text() text: string;
  @Text() proof: string;
}

export class VerdictDto {
  @IsUUID() id: string;
  @IsBoolean() ok: boolean;
  @Text((verdict) => (verdict as unknown as VerdictDto).ok === false) why?: string;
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
  @IsOptional() @IsArray() @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => LearnedDto) learned?: LearnedDto[];
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => VerdictDto) checked?: VerdictDto[];
}
