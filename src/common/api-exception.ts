import { HttpException } from '@nestjs/common'
import type { ApiErrorBody } from '../shared'

/** An HTTP error whose body is already in the shared `ApiErrorBody` shape. */
export class ApiException extends HttpException {
  constructor(statusCode: number, code: string, message: string, fields?: Record<string, string>) {
    const body: ApiErrorBody = fields ? { statusCode, code, message, fields } : { statusCode, code, message }
    super(body, statusCode)
  }
}
