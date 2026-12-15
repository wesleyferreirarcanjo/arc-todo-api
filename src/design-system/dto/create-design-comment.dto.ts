import {
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsString,
  Max,
  Min,
} from 'class-validator';

export class CreateDesignCommentDto {
  @IsInt()
  breakpoint: number;

  @IsNumber()
  @Min(0)
  @Max(100)
  x_pct: number;

  @IsNumber()
  @Min(0)
  @Max(100)
  y_pct: number;

  @IsString()
  @IsNotEmpty()
  body: string;
}
