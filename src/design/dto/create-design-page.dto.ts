import {
  IsArray,
  IsOptional,
  IsString,
  IsUUID,
  ValidateIf,
} from 'class-validator';

export class CreateDesignPageDto {
  @IsString()
  name: string;

  @IsOptional()
  @IsUUID()
  folder_id?: string | null;

  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @IsUUID('all', { each: true })
  tag_ids?: string[];

  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @IsUUID('all', { each: true })
  task_ids?: string[];
}
