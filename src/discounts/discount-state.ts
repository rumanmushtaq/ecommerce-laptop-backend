import type { Prisma } from '@prisma/client'
import type { DiscountState } from '../shared'

export interface DiscountStateInput {
  active: boolean
  maxUses: number | null
  usedCount: number
  startsAt: Date | null
  endsAt: Date | null
}

/**
 * A code's state, first match wins: inactive → used_up → expired → scheduled → active. Same boundaries as the
 * checkout's promoProblem(): it has expired at endsAt exactly, and is scheduled while startsAt is still ahead.
 */
export function discountState(d: DiscountStateInput, now = new Date()): DiscountState {
  if (!d.active) return 'inactive'
  if (d.maxUses !== null && d.usedCount >= d.maxUses) return 'used_up'
  if (d.endsAt && d.endsAt <= now) return 'expired'
  if (d.startsAt && d.startsAt > now) return 'scheduled'
  return 'active'
}

/**
 * discountState() as a Prisma filter (for the list's state filter and the counts). `fields` is
 * `prisma.discountCode.fields`, used to compare usedCount with maxUses in the database.
 */
export function discountStateWhere(
  state: DiscountState,
  fields: { maxUses: Prisma.FieldRef<'DiscountCode', 'Int'> },
  now = new Date(),
): Prisma.DiscountCodeWhereInput {
  if (state === 'inactive') return { active: false }
  const usedUp: Prisma.DiscountCodeWhereInput = { maxUses: { not: null }, usedCount: { gte: fields.maxUses } }
  if (state === 'used_up') return { active: true, ...usedUp }
  const notUsedUp: Prisma.DiscountCodeWhereInput = { OR: [{ maxUses: null }, { usedCount: { lt: fields.maxUses } }] }
  const expired: Prisma.DiscountCodeWhereInput = { endsAt: { lte: now } }
  if (state === 'expired') return { active: true, AND: [notUsedUp, expired] }
  const notExpired: Prisma.DiscountCodeWhereInput = { OR: [{ endsAt: null }, { endsAt: { gt: now } }] }
  if (state === 'scheduled') return { active: true, AND: [notUsedUp, notExpired, { startsAt: { gt: now } }] }
  return { active: true, AND: [notUsedUp, notExpired, { OR: [{ startsAt: null }, { startsAt: { lte: now } }] }] }
}
