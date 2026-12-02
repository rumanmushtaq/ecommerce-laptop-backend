import type { AuthToken, AuthTokenPurpose, Prisma } from '@prisma/client'
import { ApiException } from '../common/api-exception'
import { hashToken, newOpaqueToken } from './tokens'

/** The admin user or shopper a one-time token belongs to. */
export type TokenOwner = { userId: string } | { customerId: string }

type Db = Pick<Prisma.TransactionClient, 'authToken'>

export const invalidToken = () => new ApiException(400, 'INVALID_TOKEN', 'This link is invalid or has expired. Please request a new one')

function ownerWhere(owner: TokenOwner): Prisma.AuthTokenWhereInput {
  return 'userId' in owner ? { userId: owner.userId } : { customerId: owner.customerId }
}

/**
 * Creates an emailed one-time token and returns the raw value (only its SHA-256 is stored).
 * Earlier unused tokens of the same purpose and owner stop working, so only the newest link is live.
 */
export async function issueAuthToken(db: Db, purpose: AuthTokenPurpose, owner: TokenOwner, ttlSeconds: number): Promise<string> {
  const now = new Date()
  await db.authToken.updateMany({ where: { ...ownerWhere(owner), purpose, usedAt: null }, data: { usedAt: now } })
  const raw = newOpaqueToken()
  await db.authToken.create({
    data: { purpose, ...owner, tokenHash: hashToken(raw), createdAt: now, expiresAt: new Date(now.getTime() + ttlSeconds * 1000) },
  })
  return raw
}

/**
 * The live token row, or 400 INVALID_TOKEN if it is unknown, of another purpose, of the other kind of
 * owner, already used or expired. Read-only: lets a caller reject a bad link before slow work (argon2).
 */
export async function findLiveAuthToken(db: Db, purpose: AuthTokenPurpose, ownerKind: 'user' | 'customer', raw: string): Promise<AuthToken> {
  const row = await db.authToken.findUnique({ where: { tokenHash: hashToken(raw) } })
  const ownerId = ownerKind === 'user' ? row?.userId : row?.customerId
  if (!row || row.purpose !== purpose || !ownerId || row.usedAt || row.expiresAt.getTime() <= Date.now()) throw invalidToken()
  return row
}

/**
 * Like `findLiveAuthToken`, then marks the token used. Run it inside the transaction that acts on it,
 * so a failed action leaves the link usable.
 */
export async function consumeAuthToken(db: Db, purpose: AuthTokenPurpose, ownerKind: 'user' | 'customer', raw: string): Promise<AuthToken> {
  const row = await findLiveAuthToken(db, purpose, ownerKind, raw)
  // Mark used only if still unused, so two concurrent uses cannot both succeed.
  const { count } = await db.authToken.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } })
  if (count !== 1) throw invalidToken()
  return row
}

/** `${origin}${path}?token=…` for an emailed link (origin from config, trailing slashes ignored). */
export function tokenLink(origin: string, path: string, token: string): string {
  return `${origin.replace(/\/+$/, '')}${path}?token=${encodeURIComponent(token)}`
}
