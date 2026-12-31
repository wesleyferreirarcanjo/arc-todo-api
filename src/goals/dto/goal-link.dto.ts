import { IsIn, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';
import { LINK_KINDS, LinkKind } from '../goal-link.entity';

export class AddGoalLinkDto {
  @IsIn(LINK_KINDS) kind: LinkKind;
  @IsString() @IsNotEmpty() @MaxLength(200) refId: string;
  @IsOptional() @IsString() @MaxLength(200) label?: string;
}

export class GoalLinkQueryDto {
  @IsIn(LINK_KINDS) kind: LinkKind;
  @IsString() @IsNotEmpty() @MaxLength(200) ref_id: string;
}

export class GoalsOfQueryDto {
  @IsIn([...LINK_KINDS, 'design']) kind: LinkKind | 'design';
  @IsString() @IsNotEmpty() @MaxLength(200) ref_id: string;
}
