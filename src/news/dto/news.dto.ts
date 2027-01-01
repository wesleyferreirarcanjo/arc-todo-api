import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsISO8601, IsOptional, IsString, IsUUID, Matches, Max, Min, NotContains } from 'class-validator';
import type { NewsKind } from '../news-entry.entity';

/** As `toISOString` writes it. Week dates are not dates for JavaScript, nor is year 0 for the database. */
const ISO = '(?!0000)\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d{1,3})?Z';
const ISO_DATE = new RegExp(`^${ISO}$`);

export class ListNewsDto {
  @IsOptional() @IsUUID() projectId?: string;
  @IsOptional() @IsIn(['change', 'notice']) kind?: NewsKind;
  /**
   * `<publishedAt>_<id>` of the last entry already shown. Its date as it was then: the entry itself
   * may be back on top by now, or gone.
   */
  @IsOptional() @Matches(new RegExp(`^${ISO}_[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$`)) before?: string;
  /** `since` of the first answer, so older pages keep the same New marks. */
  @IsOptional() @IsISO8601({ strict: true }) @Matches(ISO_DATE) since?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
}

export class SeenNewsDto {
  @IsISO8601({ strict: true }) @Matches(ISO_DATE) until: string;
}

/** The lengths are checked in news.service.ts, after trimming. */
export class CreateNoticeDto {
  /** Made by the browser: sent again after a lost answer, it makes no second notice. */
  @IsOptional() @IsUUID() id?: string;
  @IsUUID() projectId: string;
  @IsString() @NotContains('\0') title: string;
  @IsString() @NotContains('\0') body: string;
  @IsOptional() @IsBoolean() important?: boolean;
}

export class UpdateNewsDto {
  @IsOptional() @IsString() @NotContains('\0') title?: string;
  @IsOptional() @IsString() @NotContains('\0') body?: string;
}
