import { SetMetadata, UseGuards, applyDecorators } from '@nestjs/common'
import type { Permission } from '../shared'
import { JwtGuard } from './jwt.guard'
import { RolesGuard } from './roles.guard'

import { PERMISSIONS_KEY } from './permissions-key'

/** Signed-in users only; with permissions, the user's role must have every one of them (403 FORBIDDEN). */
export function Auth(...permissions: Permission[]) {
  return applyDecorators(SetMetadata(PERMISSIONS_KEY, permissions), UseGuards(JwtGuard, RolesGuard))
}
