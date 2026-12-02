import { createHash, randomBytes } from 'node:crypto'

export const ACCESS_TTL_SECONDS = 15 * 60
export const REFRESH_TTL_SECONDS = 30 * 24 * 60 * 60

/** 32 random bytes, base64url. Only its hash is stored. */
export function newRefreshToken(): string {
  return randomBytes(32).toString('base64url')
}

export function hashToken(raw: string): string {
  return createHash('sha256').update(raw).digest('hex')
}

export interface IssuedTokens {
  accessToken: string
  refreshToken: string
}

export interface AccessPayload {
  sub: string
  role: string
}
