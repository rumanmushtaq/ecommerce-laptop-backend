import { createParamDecorator } from '@nestjs/common'
import type { ExecutionContext } from '@nestjs/common'
import type { SessionUser } from '../shared'
import type { AuthedRequest } from './jwt.guard'

/** The signed-in user (use under `@Auth()`). */
export const CurrentUser = createParamDecorator((_data: unknown, context: ExecutionContext): SessionUser => {
  const user = context.switchToHttp().getRequest<AuthedRequest>().user
  if (!user) throw new Error('@CurrentUser() used on a route without @Auth()')
  return user
})
