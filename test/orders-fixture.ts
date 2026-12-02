import type { INestApplication } from '@nestjs/common'
import request from 'supertest'
import type { CheckoutQuote, CheckoutResult, OrderDetail, OrderStatus } from '../src/shared'
import type { PrismaService } from '../src/prisma/prisma.service'
import { CSRF } from './helpers'
import { buildStoreCatalog } from './store-fixture'
import type { StoreFixture } from './store-fixture'

export type Agent = ReturnType<typeof request.agent>

/** The store catalog plus empty discount codes and site content (default shipping: Rs 500, free over Rs 100,000). */
export async function buildOrdersFixture(app: INestApplication, db: PrismaService): Promise<StoreFixture> {
  const f = await buildStoreCatalog(app, db)
  await db.$executeRawUnsafe('TRUNCATE TABLE "DiscountCode", "SiteContent" RESTART IDENTITY CASCADE')
  return f
}

export const ADDRESS = {
  name: 'Hina Khan',
  phone: '0300 1234567',
  email: 'hina.k@mail.com',
  address: 'House 12, Street 4, DHA Phase 5',
  city: 'Lahore',
  province: 'Punjab',
} as const
/** ADDRESS.phone as the API stores it */
export const PHONE = '+923001234567'

export type Line = { variantId: string; quantity: number }

export function quoteReq(app: INestApplication | Agent, lines: Line[], promoCode?: string) {
  const r = 'getHttpServer' in app ? request(app.getHttpServer()) : app
  return r.post('/checkout/quote').set(CSRF).send({ lines, ...(promoCode ? { promoCode } : {}) })
}

export function checkoutReq(app: INestApplication | Agent, body: Record<string, unknown>) {
  const r = 'getHttpServer' in app ? request(app.getHttpServer()) : app
  return r.post('/checkout').set(CSRF).send(body)
}

/** Quotes, then checks out with the quoted total. Fails the test on anything but 201. */
export async function placeOrder(
  app: INestApplication | Agent,
  lines: Line[],
  opts: { promoCode?: string; address?: Record<string, unknown> } = {},
): Promise<CheckoutResult & { quote: CheckoutQuote }> {
  const q = await quoteReq(app, lines, opts.promoCode)
  if (q.status !== 200) throw new Error(`quote failed: ${q.status} ${JSON.stringify(q.body)}`)
  const res = await checkoutReq(app, { ...ADDRESS, ...opts.address, lines, promoCode: opts.promoCode, expectedTotal: q.body.total })
  if (res.status !== 201) throw new Error(`checkout failed: ${res.status} ${JSON.stringify(res.body)}`)
  return { ...(res.body as CheckoutResult), quote: q.body as CheckoutQuote }
}

export async function orderIdOf(db: PrismaService, number: string): Promise<string> {
  return (await db.order.findUniqueOrThrow({ where: { number }, select: { id: true } })).id
}

export function moveReq(agent: Agent, id: string, status: OrderStatus, extra: Record<string, unknown> = {}) {
  const body = status === 'SHIPPED' ? { status, courier: 'TCS', trackingNumber: 'TCS-778812', ...extra } : { status, ...extra }
  return agent.post(`/orders/${id}/status`).set(CSRF).send(body)
}

/** Moves an order along the given statuses (SHIPPED with TCS), failing on any non-200. */
export async function advance(agent: Agent, id: string, ...statuses: OrderStatus[]): Promise<OrderDetail> {
  let last: OrderDetail | undefined
  for (const s of statuses) {
    const res = await moveReq(agent, id, s)
    if (res.status !== 200) throw new Error(`move to ${s} failed: ${res.status} ${JSON.stringify(res.body)}`)
    last = res.body as OrderDetail
  }
  return last!
}

export const TO_DELIVERED: OrderStatus[] = ['CONFIRMED', 'PACKED', 'SHIPPED', 'DELIVERED']

/** Places an order and takes it to DELIVERED + PAID. */
export async function deliveredOrder(app: INestApplication, owner: Agent, db: PrismaService, lines: Line[], address: Record<string, unknown> = {}) {
  const placed = await placeOrder(app, lines, { address })
  const id = await orderIdOf(db, placed.number)
  await advance(owner, id, ...TO_DELIVERED)
  const paid = await owner.post(`/orders/${id}/payment`).set(CSRF).send({ status: 'PAID' })
  if (paid.status !== 200) throw new Error(`payment failed: ${paid.status} ${JSON.stringify(paid.body)}`)
  return { ...placed, id, detail: paid.body as OrderDetail }
}

export function makePromo(
  db: PrismaService,
  data: { code: string; type: 'PERCENT' | 'FIXED'; value: number; minSubtotal?: number; maxUses?: number | null; usedCount?: number; startsAt?: Date; endsAt?: Date; active?: boolean },
) {
  return db.discountCode.create({ data })
}

export function setShipping(db: PrismaService, flatFee: number, freeOver: number) {
  return db.siteContent.upsert({ where: { key: 'shipping' }, create: { key: 'shipping', value: { flatFee, freeOver } }, update: { value: { flatFee, freeOver } } })
}

export const stockOf = async (db: PrismaService, variantId: string) => (await db.variant.findUniqueOrThrow({ where: { id: variantId } })).stock
