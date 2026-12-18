import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { appError } from '../errors/app-errors';
import { UsersService } from '../users/users.service';

export interface JwtPayload {
  sub: string;
  username: string;
  purpose?: string;
  /** Set on scoped non-member tokens, e.g. 'presentation' viewer tokens (#arc-1069). */
  typ?: string;
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    configService: ConfigService,
    private readonly usersService: UsersService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: configService.get<string>('JWT_SECRET', 'change-me'),
    });
  }

  async validate(payload: JwtPayload) {
    if (payload.purpose) {
      throw appError('AUTH_MOBILE_TOKEN_SCOPE');
    }
    // A presentation viewer token never authenticates a member route.
    if (payload.typ || !payload.sub) {
      throw appError('AUTH_SESSION_EXPIRED');
    }
    const user = await this.usersService.findById(payload.sub);
    if (!user) {
      throw appError('AUTH_JWT_USER_MISSING');
    }
    return { id: user.id, username: user.username };
  }
}
