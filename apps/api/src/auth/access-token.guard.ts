import { Inject, Injectable, SetMetadata, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { AuthService, type AuthenticatedSession } from './auth.service.js';

export interface AuthenticatedRequest extends Request {
  auth: AuthenticatedSession;
}

/** Marks routes that do not require an access JWT. */
export function Public() {
  return SetMetadata(AccessTokenGuard, true);
}

@Injectable()
export class AccessTokenGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Pick<Reflector, 'getAllAndOverride'>,
    @Inject(AuthService) private readonly auth: Pick<AuthService, 'authenticate'>,
  ) {}

  /** Requires an active session unless the route is marked public. */
  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(AccessTokenGuard, [context.getHandler(), context.getClass()])) {
      return true;
    }
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    request.auth = await this.auth.authenticate(request.headers.authorization);
    return true;
  }
}
