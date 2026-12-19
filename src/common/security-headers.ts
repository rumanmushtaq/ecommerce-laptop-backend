import type { NextFunction, Request, Response } from 'express'
import { DOCS_PATH } from '../docs/swagger'

/**
 * Helmet-style headers on every response. The API only answers JSON, files and redirects, so its CSP allows
 * nothing and no one may frame it. Swagger UI (/docs) runs its own scripts and styles, so it keeps only the
 * framing and sniffing rules.
 */
export function securityHeaders(production: boolean) {
  return (req: Request, res: Response, next: NextFunction): void => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
    const docs = req.path === `/${DOCS_PATH}` || req.path.startsWith(`/${DOCS_PATH}/`) || req.path.startsWith(`/${DOCS_PATH}-`)
    res.setHeader('Content-Security-Policy', docs ? "frame-ancestors 'none'" : "default-src 'none'; frame-ancestors 'none'")
    if (production) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains')
    next()
  }
}
