import { Injectable } from '@nestjs/common'
import type { NestMiddleware } from '@nestjs/common'
import { CSRF_HEADER } from '../shared'
import type { NextFunction, Request, Response } from 'express'
import { ApiException } from './api-exception'

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

/**
 * CSRF defence alongside SameSite=Lax cookies: every POST/PUT/PATCH/DELETE must carry
 * `x-noctis-csrf: 1` (a custom header a cross-site form cannot send).
 * Applied to every route (as global middleware), so it also covers paths with no handler.
 */
@Injectable()
export class CsrfGuard implements NestMiddleware {
  use(req: Request, _res: Response, next: NextFunction): void {
    if (!SAFE_METHODS.has(req.method.toUpperCase()) && req.headers[CSRF_HEADER] !== '1') {
      throw new ApiException(403, 'CSRF', 'Missing CSRF header')
    }
    next()
  }
}
