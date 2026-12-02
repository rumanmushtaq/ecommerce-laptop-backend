import { Injectable } from '@nestjs/common'
import type { CanActivate, ExecutionContext } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { can } from '../shared'
import type { Permission } from '../shared'
import { ApiException } from '../common/api-exception'
import type { AuthedRequest } from './jwt.guard'

import { PERMISSIONS_KEY } from './permissions-key'

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required =
      this.reflector.getAllAndOverride<Permission[] | undefined>(PERMISSIONS_KEY, [context.getHandler(), context.getClass()]) ?? []
    const user = context.switchToHttp().getRequest<AuthedRequest>().user
    if (!user) throw new ApiException(401, 'UNAUTHENTICATED', 'Please sign in')
    if (!required.every((p) => can(user.role, p))) throw new ApiException(403, 'FORBIDDEN', 'You do not have access to this')
    return true
  }
}
