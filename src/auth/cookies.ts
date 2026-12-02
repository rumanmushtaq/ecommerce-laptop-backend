import type { CookieOptions, Response } from 'express'
import { AUTH_COOKIES } from '../shared'
import { isProduction } from '../config'
import { ACCESS_TTL_SECONDS, REFRESH_TTL_SECONDS } from './tokens'
import type { IssuedTokens } from './tokens'

function base(): CookieOptions {
  return { httpOnly: true, sameSite: 'lax', secure: isProduction, path: '/' }
}

export function setAuthCookies(res: Response, tokens: IssuedTokens): void {
  res.cookie(AUTH_COOKIES.access, tokens.accessToken, { ...base(), maxAge: ACCESS_TTL_SECONDS * 1000 })
  res.cookie(AUTH_COOKIES.refresh, tokens.refreshToken, { ...base(), maxAge: REFRESH_TTL_SECONDS * 1000 })
}

export function clearAuthCookies(res: Response): void {
  res.clearCookie(AUTH_COOKIES.access, base())
  res.clearCookie(AUTH_COOKIES.refresh, base())
}
