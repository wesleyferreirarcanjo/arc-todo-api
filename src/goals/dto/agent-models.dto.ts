import { Type } from 'class-transformer';
import { IsIn, IsObject, IsOptional, IsString, Matches, ValidateNested } from 'class-validator';
import { Effort, EFFORTS, MODEL_NAME } from '../agent-models.util';

export class ModelChoiceDto {
  @IsString()
  @Matches(MODEL_NAME)
  model: string;

  @IsIn(EFFORTS)
  effort: Effort;
}

/** Left out: no change. Null: back to the level above. */
export class SaveAgentModelsDto {
  @IsOptional() @IsObject() @ValidateNested() @Type(() => ModelChoiceDto)
  claude_code?: ModelChoiceDto | null;

  @IsOptional() @IsObject() @ValidateNested() @Type(() => ModelChoiceDto)
  codex?: ModelChoiceDto | null;

  @IsOptional() @IsObject() @ValidateNested() @Type(() => ModelChoiceDto)
  claude_code_lead?: ModelChoiceDto | null;

  @IsOptional() @IsObject() @ValidateNested() @Type(() => ModelChoiceDto)
  codex_lead?: ModelChoiceDto | null;
}
