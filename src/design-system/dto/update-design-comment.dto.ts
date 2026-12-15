import { IsIn, IsOptional, IsString } from 'class-validator';

export class UpdateDesignCommentDto {
  @IsIn(['open', 'resolved'])
  status: 'open' | 'resolved';

  @IsOptional()
  @IsString()
  resolution_note?: string;
}
