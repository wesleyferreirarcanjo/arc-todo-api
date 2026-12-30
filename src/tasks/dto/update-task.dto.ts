import {
  IsBoolean,
  IsArray,
  IsDateString,
  IsIn,
  IsEnum,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  ValidateIf,
} from 'class-validator';
import { TaskCriticity, TaskStatus } from '../task.enums';
import { UpdateQaChecklistStateDto } from './update-qa-checklist-state.dto';

export class UpdateTaskDto {
  @IsOptional()
  @IsString()
  title?: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsString()
  businessDescription?: string;

  @IsOptional()
  @IsString()
  planCodeDescription?: string;

  @IsOptional()
  @IsString()
  testDescription?: string;

  @ValidateIf((_, value) => value !== undefined)
  @IsIn([1])
  verificationPlanVersion?: 1;

  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  verificationOutcomes?: import('../verification-plan').AcceptanceOutcome[];

  @IsOptional()
  @IsEnum(TaskStatus)
  status?: TaskStatus;

  @IsOptional()
  @IsEnum(TaskCriticity)
  criticity?: TaskCriticity;

  @IsOptional()
  @IsDateString()
  dueDate?: string | null;

  @IsOptional()
  @IsUUID()
  projectId?: string;

  @IsOptional()
  @IsUUID()
  parentTaskId?: string | null;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsUUID()
  assigneeId?: string | null;

  @IsOptional()
  @IsString()
  category?: string;

  @IsOptional()
  @IsObject()
  metadata?: Record<string, unknown>;

  @IsOptional()
  @IsBoolean()
  isBug?: boolean;

  /** Marks a new bug report on a task that is already a bug (history only, not persisted). */
  @IsOptional()
  @IsBoolean()
  reReport?: boolean;

  @IsOptional()
  @IsString()
  bugReason?: string | null;

  @IsOptional()
  @IsObject()
  qaChecklistState?: UpdateQaChecklistStateDto;
}
