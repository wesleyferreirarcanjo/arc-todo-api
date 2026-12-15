import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
} from 'class-validator';

export class UpdateDesignBoardDto {
  @IsOptional()
  @IsIn(['component', 'page'])
  kind?: 'component' | 'page';

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  name?: string;

  @IsOptional()
  @IsString()
  slug?: string;

  @IsOptional()
  @IsString()
  html?: string;

  @IsOptional()
  @IsInt()
  sort_order?: number;

  @IsOptional()
  @IsIn(['live', 'planned'])
  status?: 'live' | 'planned' | null;

  @IsOptional()
  @IsUUID()
  task_id?: string | null;
}
