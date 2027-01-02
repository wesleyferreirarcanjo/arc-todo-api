import { Allow, ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import type { StartTool } from '../start-text.util';
import { KINDS, type GoalKind } from './goal.dto';

const TOOLS: StartTool[] = ['claude_code', 'codex', 'other'];

export class CreateBatchDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(50) @IsUUID(undefined, { each: true }) goal_ids: string[];
  @IsIn(TOOLS) tool: StartTool;
  /** Still sent by older clients. Ignored: the goals say how many agents they need. */
  @Allow() agents?: unknown;
}

export class TakeBatchDto {
  @IsString() @IsNotEmpty() @MaxLength(200) mcp_session_id: string;
  @IsString() @IsNotEmpty() @MaxLength(120) agent_name: string;
  /** The project of the agent's folder, when it said one. */
  @IsOptional() @IsUUID() project_id?: string;
}

export class StartGoalsDto {
  @IsString() @IsNotEmpty() @MaxLength(200) mcp_session_id: string;
  @IsString() @IsNotEmpty() @MaxLength(120) agent_name: string;
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(50) @IsUUID(undefined, { each: true }) goal_ids?: string[];
  /** A system or a feature. */
  @IsOptional() @IsUUID() system_id?: string;
  @IsOptional() @IsIn(KINDS) kind?: GoalKind;
}
