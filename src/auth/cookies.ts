import type { CookieOptions, Request, Response } from 'express'
import { AUTH_COOKIES } from '../shared'
import { isProduction } from '../config'
import { ACCESS_TTL_SECONDS, REFRESH_TTL_SECONDS } from './tokens'
import type { IssuedTokens } from './tokens'

/** Names of one access/refresh cookie pair: admin `nx_*` or shopper `nc_*`. */
export interface CookieNames {
  access: string
  refresh: string
}

function base(): CookieOptions {
  return { httpOnly: true, sameSite: 'lax', secure: isProduction, path: '/' }
}

export function setSessionCookies(res: Response, names: CookieNames, tokens: IssuedTokens): void {
  res.cookie(names.access, tokens.accessToken, { ...base(), maxAge: ACCESS_TTL_SECONDS * 1000 })
  res.cookie(names.refresh, tokens.refreshToken, { ...base(), maxAge: REFRESH_TTL_SECONDS * 1000 })
}

export function clearSessionCookies(res: Response, names: CookieNames): void {
  res.clearCookie(names.access, base())
  res.clearCookie(names.refresh, base())
}

export function readCookie(req: Request, name: string): string | undefined {
  return (req.cookies as Record<string, string | undefined> | undefined)?.[name]
}

export function setAuthCookies(res: Response, tokens: IssuedTokens): void {
  setSessionCookies(res, AUTH_COOKIES, tokens)
}

export function clearAuthCookies(res: Response): void {
  clearSessionCookies(res, AUTH_COOKIES)
}
