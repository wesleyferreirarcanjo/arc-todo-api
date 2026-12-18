import { Transform } from 'class-transformer';
import {
  IsArray,
  IsDateString,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  ValidateIf,
} from 'class-validator';
import { REVIEW_FILTERS, type ReviewFilter } from '../design-reviewer.util';

export const operands = {
  create_folder: ['name', 'parent_id', 'before_folder_id'],
  rename_folder: ['folder_id', 'name'],
  move_folder: ['folder_id', 'parent_id', 'before_folder_id'],
  delete_folder: ['folder_id'],
  create_tag: ['name', 'color'],
  update_tag: ['tag_id', 'name', 'color'],
  delete_tag: ['tag_id'],
  organize_pages: [
    'page_ids',
    'folder_id',
    'before_page_id',
    'add_tag_ids',
    'remove_tag_ids',
    'add_task_ids',
    'remove_task_ids',
  ],
};

export class DesignOrganizationDto {
  @IsIn(Object.keys(operands))
  action: keyof typeof operands;

  @ValidateIf((_, value) => value !== undefined)
  @IsString()
  @Matches(/\S/)
  name?: string;

  @ValidateIf((_, value) => value !== undefined)
  @Matches(/^#[a-fA-F0-9]{6}$/)
  color?: string;

  @IsOptional()
  @IsUUID()
  folder_id?: string | null;

  @IsOptional()
  @IsUUID()
  parent_id?: string | null;

  @IsOptional()
  @IsUUID()
  before_folder_id?: string | null;

  @IsOptional()
  @IsUUID()
  before_page_id?: string | null;

  @IsOptional()
  @IsUUID()
  tag_id?: string | null;

  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @IsUUID('all', { each: true })
  page_ids?: string[];

  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @IsUUID('all', { each: true })
  add_tag_ids?: string[];

  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @IsUUID('all', { each: true })
  remove_tag_ids?: string[];

  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @IsUUID('all', { each: true })
  add_task_ids?: string[];

  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @IsUUID('all', { each: true })
  remove_task_ids?: string[];
}

export class DesignPageQuery {
  @IsOptional()
  @IsString()
  q?: string;

  @IsOptional()
  @IsUUID()
  folder_id?: string;

  @IsOptional()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.split(',') : value,
  )
  @IsArray()
  @IsUUID('all', { each: true })
  tag_ids?: string[];

  @IsOptional()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.split(',') : value,
  )
  @IsArray()
  @IsUUID('all', { each: true })
  task_ids?: string[];

  @IsOptional()
  @IsDateString({ strict: true })
  updated_from?: string;

  @IsOptional()
  @IsDateString({ strict: true })
  updated_before?: string;

  @IsOptional()
  @IsIn(['true', 'false'])
  has_open_comments?: string;

  @IsOptional()
  @IsIn(REVIEW_FILTERS)
  review_status?: ReviewFilter;
}
