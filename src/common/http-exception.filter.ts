import { Catch, HttpException, Logger } from '@nestjs/common'
import type { ArgumentsHost, ExceptionFilter } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import type { ApiErrorBody } from '../shared'
import type { Response } from 'express'
import { isZodError, validationBody } from './zod-issues'

const CODE_BY_STATUS: Record<number, string> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  405: 'METHOD_NOT_ALLOWED',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
  429: 'RATE_LIMITED',
  503: 'UNAVAILABLE',
}

const DEFAULT_MESSAGE: Record<number, string> = {
  401: 'Please sign in',
  403: 'You do not have access to this',
  404: 'Not found',
  429: 'Too many attempts. Please wait a minute and try again',
}

function codeFor(status: number): string {
  return CODE_BY_STATUS[status] ?? (status >= 500 ? 'INTERNAL' : 'ERROR')
}

function isErrorBody(v: unknown): v is ApiErrorBody {
  return typeof v === 'object' && v !== null && typeof (v as ApiErrorBody).code === 'string' && typeof (v as ApiErrorBody).statusCode === 'number'
}

/** Every thrown value → the shared `ApiErrorBody`. */
export function toErrorBody(exception: unknown): ApiErrorBody {
  if (exception instanceof HttpException) {
    const status = exception.getStatus()
    const response = exception.getResponse()
    if (isErrorBody(response)) return response
    let message: string | undefined
    if (typeof response === 'string') message = response
    else if (typeof response === 'object' && response !== null) {
      const m = (response as { message?: unknown }).message
      message = Array.isArray(m) ? m.join(', ') : typeof m === 'string' ? m : undefined
    }
    // Nest's built-in defaults ("Forbidden resource", "ThrottlerException: ...") read badly in the UI.
    if (!message || message.startsWith('ThrottlerException') || message === 'Forbidden resource' || message.startsWith('Cannot ')) {
      message = DEFAULT_MESSAGE[status] ?? message ?? 'Request failed'
    }
    return { statusCode: status, code: codeFor(status), message }
  }

  if (isZodError(exception)) return validationBody(exception.issues)

  if (exception instanceof Prisma.PrismaClientKnownRequestError) {
    if (exception.code === 'P2002') {
      const target = exception.meta?.target
      const names = Array.isArray(target) ? target.map(String) : typeof target === 'string' ? [target] : []
      const fields = Object.fromEntries(names.map((n) => [n, 'Already in use']))
      return { statusCode: 409, code: 'CONFLICT', message: 'That value is already in use', ...(names.length ? { fields } : {}) }
    }
    if (exception.code === 'P2025') return { statusCode: 404, code: 'NOT_FOUND', message: 'Not found' }
  }

  // body-parser and similar express errors carry a 4xx status and a safe message.
  const status = (exception as { status?: unknown; statusCode?: unknown } | null)?.status ?? (exception as { statusCode?: unknown } | null)?.statusCode
  if (typeof status === 'number' && status >= 400 && status < 500) {
    const expose = (exception as { expose?: unknown }).expose === true
    const message = expose && exception instanceof Error ? exception.message : 'Bad request'
    return { statusCode: status, code: codeFor(status), message }
  }

  return { statusCode: 500, code: 'INTERNAL', message: 'Something went wrong. Please try again' }
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Exceptions')

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>()
    const body = toErrorBody(exception)
    if (body.statusCode >= 500) this.logger.error(exception instanceof Error ? (exception.stack ?? exception.message) : String(exception))
    if (res.headersSent) return
    res.status(body.statusCode).json(body)
  }
}
