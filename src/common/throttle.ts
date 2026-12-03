import { SetMetadata } from '@nestjs/common'
import type { ExecutionContext } from '@nestjs/common'
import { Reflector } from '@nestjs/core'

/**
 * Named rate-limit buckets. Every route guarded with `@UseGuards(ThrottlerGuard)` counts against exactly one
 * bucket: 'login' unless the handler says otherwise with `@ThrottleBucket(...)`.
 */
export type ThrottleBucketName = 'login' | 'bag' | 'checkout' | 'track' | 'cron'

const THROTTLE_BUCKET = 'noctis:throttle-bucket'
const reflector = new Reflector()

export const ThrottleBucket = (name: ThrottleBucketName) => SetMetadata(THROTTLE_BUCKET, name)

export function throttleBucketOf(context: ExecutionContext): ThrottleBucketName {
  return reflector.get<ThrottleBucketName | undefined>(THROTTLE_BUCKET, context.getHandler()) ?? 'login'
}
