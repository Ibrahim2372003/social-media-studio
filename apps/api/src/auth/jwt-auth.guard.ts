import {
  CanActivate,
  createParamDecorator,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Request } from 'express';

export interface AuthenticatedUser {
  id: string;
  /** USER for an ordinary account, DEMO for a demo visitor, GUEST for the read-only showcase. */
  role: SessionRole;
}

export const SESSION_ROLE_DEMO = 'DEMO';
export const SESSION_ROLE_GUEST = 'GUEST';

export type SessionRole = 'USER' | 'DEMO' | 'GUEST';

interface RequestWithUser extends Request {
  user?: AuthenticatedUser;
}

/**
 * Verifies the Bearer access token and attaches the caller as `request.user`.
 * Ownership rule for every module: scope queries to `user.id` from the token,
 * never to an id taken from the request body or query.
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(private readonly jwt: JwtService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<RequestWithUser>();
    const header = request.headers.authorization;
    if (!header?.startsWith('Bearer ')) {
      throw new UnauthorizedException('Missing bearer token.');
    }
    try {
      const payload = await this.jwt.verifyAsync<{ sub: string; role?: string }>(header.slice(7));
      request.user = {
        id: payload.sub,
        role:
          payload.role === SESSION_ROLE_GUEST
            ? 'GUEST'
            : payload.role === SESSION_ROLE_DEMO
              ? 'DEMO'
              : 'USER',
      };
      return true;
    } catch {
      throw new UnauthorizedException('Invalid or expired access token.');
    }
  }
}

/** Parameter decorator: `@CurrentUser() user` inside guarded handlers. */
export const CurrentUser = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AuthenticatedUser => {
    const request = context.switchToHttp().getRequest<RequestWithUser>();
    if (!request.user) {
      throw new UnauthorizedException('Missing authenticated user.');
    }
    return request.user;
  },
);
