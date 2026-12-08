import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import { SESSION_ROLE_GUEST } from './jwt-auth.guard.js';

/** Methods a read-only guest session may use. */
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Guest mode is read-only on the server, not just in the UI.
 *
 * Registered as a global guard, so it runs before every route: any request
 * that is not a read and carries a guest token is refused here, whatever
 * the client sends and whatever the route would have done. A request with
 * no token, or with an ordinary or demo token, passes straight through and
 * is handled exactly as before.
 */
@Injectable()
export class GuestReadOnlyGuard implements CanActivate {
  constructor(private readonly jwt: JwtService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    if (SAFE_METHODS.has(request.method)) return true;

    const header = request.headers.authorization;
    if (!header?.startsWith('Bearer ')) return true;

    let role: string | undefined;
    try {
      const payload = await this.jwt.verifyAsync<{ role?: string }>(header.slice(7));
      role = payload.role;
    } catch {
      // An invalid token is the route guard's problem (it answers 401).
      return true;
    }

    if (role === SESSION_ROLE_GUEST) {
      throw new HttpException(
        {
          error: 'guest_read_only',
          message: 'Guest mode is read-only. Create an account to make changes.',
        },
        HttpStatus.FORBIDDEN,
      );
    }

    return true;
  }
}
