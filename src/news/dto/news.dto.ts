import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsISO8601, IsOptional, IsString, IsUUID, Max, Min } from 'class-validator';
import type { NewsKind } from '../news-entry.entity';

export class ListNewsDto {
  @IsOptional() @IsUUID() projectId?: string;
  @IsOptional() @IsIn(['change', 'notice']) kind?: NewsKind;
  /** The last entry already shown. */
  @IsOptional() @IsUUID() before?: string;
  /** `since` of the first answer, so older pages keep the same New marks. */
  @IsOptional() @IsISO8601({ strict: true }) since?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
}

export class SeenNewsDto {
  @IsISO8601({ strict: true }) until: string;
}

/** The lengths are checked in news.service.ts, after trimming. */
export class CreateNoticeDto {
  /** Made by the browser: sent again after a lost answer, it makes no second notice. */
  @IsOptional() @IsUUID() id?: string;
  @IsUUID() projectId: string;
  @IsString() title: string;
  @IsString() body: string;
  @IsOptional() @IsBoolean() important?: boolean;
}

export class UpdateNewsDto {
  @IsOptional() @IsString() title?: string;
  @IsOptional() @IsString() body?: string;
}
