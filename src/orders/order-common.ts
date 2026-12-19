import type { Prisma, ReturnStatus } from '@prisma/client'
import { RETURN_WINDOW_DAYS } from '../shared'
import type { OrderListItem } from '../shared'
import { ApiException } from '../common/api-exception'
import { config } from '../config'

/** Returns that are still being handled (they hold their items: no second request may cover them). */
export const OPEN_RETURN_STATUSES: ReturnStatus[] = ['REQUESTED', 'APPROVED', 'RECEIVED']
/** Returns whose items count as returned or on their way back (everything except REJECTED). */
export const LIVE_RETURN_STATUSES: ReturnStatus[] = ['REQUESTED', 'APPROVED', 'RECEIVED', 'REFUNDED']

/** Same answer whether the number or the phone is wrong, so the endpoint never confirms that an order exists. */
export const orderNotFound = () => new ApiException(404, 'NOT_FOUND', 'We could not find an order with that number and phone')

/**
 * The path that opens an order without signing in. The phone rides in the #fragment, which browsers never
 * send to a server, so it stays out of access logs, Referer headers and analytics; the page reads it and
 * then removes it from the address bar.
 */
export function trackPath(number: string, phone: string): string {
  return `/track?${new URLSearchParams({ number }).toString()}#${new URLSearchParams({ phone }).toString()}`
}

/** Shopper-facing link that opens the order without signing in (see trackPath). */
export function trackUrl(number: string, phone: string): string {
  return `${config.WEB_ORIGIN}${trackPath(number, phone)}`
}

/** "House 12, Street 4, DHA Phase 5" → "House 12, Street …": enough to recognise, not enough to find the door. */
export function addressHint(address: string): string {
  const clean = address.replace(/\s+/g, ' ').trim()
  const keep = Math.min(18, Math.ceil(clean.length / 2))
  let cut = clean.slice(0, keep)
  // Never end on half a word
  const space = cut.lastIndexOf(' ')
  if (keep < clean.length && clean[keep] !== ' ' && space >= 6) cut = cut.slice(0, space)
  return `${cut.replace(/[\s,]+$/, '')} …`
}

const DAY_MS = 86_400_000

/** Delivered within the last RETURN_WINDOW_DAYS days. */
export function insideReturnWindow(order: { status: string; deliveredAt: Date | null }, now = new Date()): boolean {
  if (order.status !== 'DELIVERED' || !order.deliveredAt) return false
  return now.getTime() - order.deliveredAt.getTime() <= RETURN_WINDOW_DAYS * DAY_MS
}

/** Units of each order item that are already returned or in a live (not rejected) request. */
export function claimedByItem(returns: { status: ReturnStatus; items: { orderItemId: string; quantity: number }[] }[]): Map<string, number> {
  const claimed = new Map<string, number>()
  for (const r of returns) {
    if (!LIVE_RETURN_STATUSES.includes(r.status)) continue
    for (const i of r.items) claimed.set(i.orderItemId, (claimed.get(i.orderItemId) ?? 0) + i.quantity)
  }
  return claimed
}

/** Pakistan time (UTC+5, no daylight saving): admin date filters mean whole local days. */
export function pktDayStart(isoDate: string, addDays = 0): Date {
  const d = new Date(`${isoDate}T00:00:00+05:00`)
  return new Date(d.getTime() + addDays * DAY_MS)
}

/** Digits a shopper or admin might type for a phone, matched against the stored +92XXXXXXXXXX. */
export function phoneDigits(q: string): string | undefined {
  const digits = q.replace(/[\s()+-]/g, '')
  if (!/^\d{4,}$/.test(digits)) return undefined
  return digits.replace(/^(?:92|0)/, '')
}

// ---------- Admin list rows ----------

export const orderListSelect = {
  id: true,
  number: true,
  status: true,
  paymentStatus: true,
  shipCity: true,
  total: true,
  createdAt: true,
  customer: { select: { id: true, name: true, phone: true } },
  items: { select: { quantity: true } },
  returns: { where: { status: { in: OPEN_RETURN_STATUSES } }, select: { id: true }, take: 1 },
} satisfies Prisma.OrderSelect

export type OrderListRow = Prisma.OrderGetPayload<{ select: typeof orderListSelect }>

export function toOrderListItem(o: OrderListRow): OrderListItem {
  return {
    id: o.id,
    number: o.number,
    status: o.status,
    paymentStatus: o.paymentStatus,
    customer: o.customer,
    city: o.shipCity,
    itemCount: o.items.reduce((sum, i) => sum + i.quantity, 0),
    total: o.total,
    hasOpenReturn: o.returns.length > 0,
    createdAt: o.createdAt.toISOString(),
  }
}

/** Search across order number, customer name/phone/email (order and account) and item SKUs. */
export function orderSearchWhere(q: string): Prisma.OrderWhereInput {
  const contains = { contains: q, mode: 'insensitive' as const }
  const or: Prisma.OrderWhereInput[] = [
    { number: contains },
    { shipName: contains },
    { shipEmail: contains },
    { customer: { name: contains } },
    { customer: { email: contains } },
    { items: { some: { sku: contains } } },
  ]
  const digits = phoneDigits(q)
  if (digits) or.push({ shipPhone: { contains: digits } }, { customer: { phone: { contains: digits } } })
  return { OR: or }
}
