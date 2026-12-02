import { Injectable } from '@nestjs/common'
import type { CanActivate, ExecutionContext } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { can } from '../shared'
import type { Permission } from '../shared'
import { ApiException } from '../common/api-exception'
import type { AuthedRequest } from './jwt.guard'

import { ANY_PERMISSIONS_KEY, PERMISSIONS_KEY } from './permissions-key'

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required =
      this.reflector.getAllAndOverride<Permission[] | undefined>(PERMISSIONS_KEY, [context.getHandler(), context.getClass()]) ?? []
    const anyOf = this.reflector.getAllAndOverride<Permission[] | undefined>(ANY_PERMISSIONS_KEY, [context.getHandler(), context.getClass()]) ?? []
    const user = context.switchToHttp().getRequest<AuthedRequest>().user
    if (!user) throw new ApiException(401, 'UNAUTHENTICATED', 'Please sign in')
    const allowed = required.every((p) => can(user.role, p)) && (anyOf.length === 0 || anyOf.some((p) => can(user.role, p)))
    if (!allowed) throw new ApiException(403, 'FORBIDDEN', 'You do not have access to this')
    return true
  }
}
