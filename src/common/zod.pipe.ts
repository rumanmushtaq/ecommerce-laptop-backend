import type { PipeTransform } from '@nestjs/common'
import type { ZodType } from 'zod'
import { ApiException } from './api-exception'
import { validationBody } from './zod-issues'

/** Validates and normalises a request part with a zod schema: `@Body(new ZodPipe(schema))`. */
export class ZodPipe<T> implements PipeTransform<unknown, T> {
  constructor(private readonly schema: ZodType<T>) {}

  transform(value: unknown): T {
    const result = this.schema.safeParse(value)
    if (result.success) return result.data
    const body = validationBody(result.error.issues)
    throw new ApiException(400, body.code, body.message, body.fields)
  }
}
