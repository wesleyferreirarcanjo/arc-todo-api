import { Equals, IsString, Matches, ValidateIf } from 'class-validator';

export class DesktopAuthorizeDto {
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{16,128}$/)
  state: string;

  @IsString()
  @Matches(/^[A-Za-z0-9_-]{43,128}$/)
  codeChallenge: string;

  /** Where the code goes. Absent means Arc IDE; `live` means the Arc Hub live page. */
  @ValidateIf((dto: DesktopAuthorizeDto) => dto.target !== undefined)
  @Equals('live')
  target?: 'live';
}
