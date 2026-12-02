import { Injectable } from '@nestjs/common'
import type { CanActivate, ExecutionContext } from '@nestjs/common'
import { AUTH_COOKIES } from '../shared'
import type { SessionUser } from '../shared'
import type { Request } from 'express'
import { AuthService } from './auth.service'

export type AuthedRequest = Request & { user?: SessionUser }

/** Reads the access cookie and puts the current user on `req.user`; 401 UNAUTHENTICATED otherwise. */
@Injectable()
export class JwtGuard implements CanActivate {
  constructor(private readonly auth: AuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AuthedRequest>()
    const token = (req.cookies as Record<string, string | undefined> | undefined)?.[AUTH_COOKIES.access]
    req.user = await this.auth.userFromAccessToken(token)
    return true
  }
}
