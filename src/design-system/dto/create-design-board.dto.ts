import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
} from 'class-validator';

export class CreateDesignBoardDto {
  @IsIn(['component', 'page'])
  kind: 'component' | 'page';

  @IsString()
  @IsNotEmpty()
  name: string;

  @IsString()
  slug: string;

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
