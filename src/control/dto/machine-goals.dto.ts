import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

export class MachineStartGoalDto {
  /** Acronyms of the projects the person allowed on this PC, in the order to look. */
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(50) @IsString({ each: true }) @MaxLength(20, { each: true }) projects: string[];
  @IsOptional() @IsUUID() goal_id?: string;
  @IsIn(['claude_code', 'codex']) tool: 'claude_code' | 'codex';
}

export class MachineGoalStateDto {
  @IsUUID() goal_id: string;
}
