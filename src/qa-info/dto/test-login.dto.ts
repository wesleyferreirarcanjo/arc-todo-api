import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

export class SaveTestLoginDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  environment: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  label: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(320)
  username: string;

  /** Empty or omitted keeps the saved password. */
  @IsOptional()
  @IsString()
  @MaxLength(1024)
  password?: string;
}

export class ReadTestLoginDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  reason: string;
}
