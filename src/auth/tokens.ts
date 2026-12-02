import { createHash, randomBytes } from 'node:crypto'

export const ACCESS_TTL_SECONDS = 15 * 60
export const REFRESH_TTL_SECONDS = 30 * 24 * 60 * 60
/** Emailed password reset links. */
export const RESET_TTL_SECONDS = 30 * 60
/** Emailed email-verification links. */
export const VERIFY_TTL_SECONDS = 48 * 60 * 60

/** 32 random bytes, base64url. Only its hash is stored. Used for refresh tokens and emailed links. */
export function newOpaqueToken(): string {
  return randomBytes(32).toString('base64url')
}

/** 32 random bytes, base64url. Only its hash is stored. */
export const newRefreshToken = newOpaqueToken

export function hashToken(raw: string): string {
  return createHash('sha256').update(raw).digest('hex')
}

export interface IssuedTokens {
  accessToken: string
  refreshToken: string
}

/**
 * Access JWT of an admin user. `kind` keeps admin and shopper tokens apart (same secret):
 * each guard rejects the other kind.
 */
export interface AccessPayload {
  sub: string
  role: string
  kind: 'user'
  /** Issued-at (seconds), added by the JWT library */
  iat?: number
}

/** Access JWT of a shopper. */
export interface CustomerAccessPayload {
  sub: string
  kind: 'customer'
  iat?: number
}

/** True when the access token was issued before the password last changed (that session must sign in again). */
export function issuedBeforePasswordChange(iat: number | undefined, changedAt: Date | null): boolean {
  if (!changedAt) return false
  return typeof iat !== 'number' || iat < Math.floor(changedAt.getTime() / 1000)
}
