import { IsString } from 'class-validator';

export class CreateDesignPageDto {
  @IsString()
  name: string;
}
