import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateBy,
  ValidateIf,
} from 'class-validator';

/** Of one message of the owner, in UTF-8 (`MAX_TEXT_BYTES` of the PC). */
export const MAX_CHAT_TEXT_BYTES = 64 * 1024;

const FitsInBytes = (max: number) =>
  ValidateBy({
    name: 'fitsInBytes',
    validator: {
      validate: (value) => typeof value === 'string' && Buffer.byteLength(value, 'utf8') <= max,
    },
  });

export class OpenChatDto {
  @IsUUID()
  chatId: string;

  /** The acronym of a project; the PC decides whether it is allowed there. None: a chat without one. */
  @ValidateIf((_, value) => value !== undefined)
  @IsString()
  @Matches(/^[A-Za-z0-9]{1,8}$/)
  project?: string;

  @IsIn(['claude', 'codex'])
  ai: 'claude' | 'codex';
}

export class SendChatMessageDto {
  @IsUUID()
  messageId: string;

  @IsString()
  @IsNotEmpty()
  @FitsInBytes(MAX_CHAT_TEXT_BYTES)
  text: string;
}

export class AnswerChatQuestionDto {
  @IsUUID()
  requestId: string;

  /** An id of the AI's adapter, passed on unchanged. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  optionId: string;
}

export class SetChatModeDto {
  @IsIn(['normal', 'full'])
  mode: 'normal' | 'full';
}

export class ChatEventsQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  after?: number;
}

export class ChatStreamQueryDto extends ChatEventsQueryDto {
  @IsOptional()
  @IsUUID()
  chat?: string;
}
