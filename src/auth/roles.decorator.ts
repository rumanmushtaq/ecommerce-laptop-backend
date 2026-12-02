import { SetMetadata, UseGuards, applyDecorators } from '@nestjs/common'
import type { Permission } from '../shared'
import { JwtGuard } from './jwt.guard'
import { RolesGuard } from './roles.guard'

import { ANY_PERMISSIONS_KEY, PERMISSIONS_KEY } from './permissions-key'

/** Signed-in users only; with permissions, the user's role must have every one of them (403 FORBIDDEN). */
export function Auth(...permissions: Permission[]) {
  return applyDecorators(SetMetadata(PERMISSIONS_KEY, permissions), UseGuards(JwtGuard, RolesGuard))
}

/** Signed-in users whose role has at least one of the permissions (403 FORBIDDEN otherwise). */
export function AuthAny(...permissions: Permission[]) {
  return applyDecorators(SetMetadata(ANY_PERMISSIONS_KEY, permissions), UseGuards(JwtGuard, RolesGuard))
}
