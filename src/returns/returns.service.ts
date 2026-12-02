import { Injectable } from '@nestjs/common'
import type { Prisma, ReturnStatus } from '@prisma/client'
import type { z } from 'zod'
import { RETURN_STATUSES, RETURN_WINDOW_DAYS, formatPKR } from '../shared'
import type {
  Page,
  ReturnDto,
  SessionUser,
  returnDecisionSchema,
  returnListQuerySchema,
  returnReceiveSchema,
  returnRefundSchema,
  returnRequestSchema,
} from '../shared'
import { notFound } from '../catalog/errors'
import { ApiException } from '../common/api-exception'
import { audit } from '../common/audit'
import { pageOf, parseSort, skipTake } from '../common/list'
import { StockService } from '../inventory/stock.service'
import type { ReturnEmailStep } from '../mail/order-templates'
import { OPEN_RETURN_STATUSES, claimedByItem, insideReturnWindow, orderNotFound, phoneDigits } from '../orders/order-common'
import { OrderMailer } from '../orders/order-mailer'
import { PrismaService } from '../prisma/prisma.service'

type ReturnRequestData = z.output<typeof returnRequestSchema>
type ReturnListQuery = z.output<typeof returnListQuerySchema>
type Decision = z.output<typeof returnDecisionSchema>
type Receive = z.output<typeof returnReceiveSchema>
type Refund = z.output<typeof returnRefundSchema>
type Tx = Prisma.TransactionClient

export type ReturnPage = Page<ReturnDto> & { counts: Record<ReturnStatus, number> }

const RETURN_SORTS = ['createdAt', 'refundAmount'] as const

const returnInclude = {
  order: {
    select: {
      id: true,
      number: true,
      total: true,
      status: true,
      paymentStatus: true,
      customer: { select: { id: true, name: true, phone: true } },
      returns: { where: { status: 'REFUNDED' }, select: { id: true, refundAmount: true } },
    },
  },
  items: { orderBy: { id: 'asc' }, include: { orderItem: { select: { productName: true, variantName: true, sku: true, unitPrice: true, unitCost: true, variantId: true } } } },
} satisfies Prisma.ReturnRequestInclude

type ReturnRow = Prisma.ReturnRequestGetPayload<{ include: typeof returnInclude }>

/** Cash actually collected on the order (COD: only once marked PAID). */
const paidOf = (o: { paymentStatus: string; total: number }) => (o.paymentStatus === 'UNPAID' ? 0 : o.total)

function toDto(r: ReturnRow): ReturnDto {
  const itemsValue = r.items.reduce((sum, i) => sum + i.orderItem.unitPrice * i.quantity, 0)
  const refundedElsewhere = r.order.returns.reduce((sum, x) => sum + (x.id === r.id ? 0 : x.refundAmount), 0)
  const refundable = Math.max(0, paidOf(r.order) - refundedElsewhere)
  return {
    id: r.id,
    status: r.status,
    reason: r.reason,
    refundAmount: r.refundAmount,
    createdAt: r.createdAt.toISOString(),
    resolvedAt: r.resolvedAt?.toISOString() ?? null,
    order: { id: r.order.id, number: r.order.number, total: r.order.total, status: r.order.status },
    customer: r.order.customer,
    items: r.items.map((i) => ({
      id: i.id,
      orderItemId: i.orderItemId,
      productName: i.orderItem.productName,
      variantName: i.orderItem.variantName,
      sku: i.orderItem.sku,
      quantity: i.quantity,
      unitPrice: i.orderItem.unitPrice,
      restock: i.restock,
    })),
    // Never more than can still be refunded on this order
    suggestedRefund: Math.min(itemsValue, refundable),
  }
}

const notReturnable = (message: string, fields?: Record<string, string>) => new ApiException(409, 'NOT_RETURNABLE', message, fields)
const badStatus = (status: ReturnStatus, action: string) =>
  new ApiException(409, 'BAD_STATUS', `A return that is ${status.toLowerCase()} cannot be ${action}`)

/** Locks the order row: return requests and refunds on one order run one at a time. */
async function lockOrder(tx: Tx, orderId: string): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`
}

@Injectable()
export class ReturnsService {
  constructor(
    private readonly db: PrismaService,
    private readonly stock: StockService,
    private readonly mailer: OrderMailer,
  ) {}

  // ---------- Shopper ----------

  /** A shopper asks for a return (number + phone, like tracking). */
  async request(input: ReturnRequestData): Promise<{ id: string; status: ReturnStatus }> {
    const found = await this.db.order.findFirst({ where: { number: input.number, shipPhone: input.phone }, select: { id: true } })
    if (!found) throw orderNotFound()
    const dupes: Record<string, string> = {}
    const seen = new Set<string>()
    input.items.forEach((it, i) => {
      if (seen.has(it.orderItemId)) dupes[`items.${i}.orderItemId`] = 'This item is listed twice'
      seen.add(it.orderItemId)
    })
    if (Object.keys(dupes).length) throw new ApiException(400, 'VALIDATION', 'Please fix the highlighted fields', dupes)

    return this.db.$transaction(async (tx) => {
      await lockOrder(tx, found.id)
      const order = await tx.order.findUniqueOrThrow({
        where: { id: found.id },
        select: {
          status: true,
          deliveredAt: true,
          items: { select: { id: true, quantity: true } },
          returns: { select: { status: true, items: { select: { orderItemId: true, quantity: true } } } },
        },
      })
      if (order.status !== 'DELIVERED') throw notReturnable('Only delivered orders can be returned')
      if (!insideReturnWindow(order)) throw notReturnable(`Returns are possible within ${RETURN_WINDOW_DAYS} days of delivery`)

      const bought = new Map(order.items.map((i) => [i.id, i.quantity]))
      const claimed = claimedByItem(order.returns)
      const open = new Set(order.returns.filter((r) => OPEN_RETURN_STATUSES.includes(r.status)).flatMap((r) => r.items.map((i) => i.orderItemId)))
      const unknown: Record<string, string> = {}
      const busy: Record<string, string> = {}
      const tooMany: Record<string, string> = {}
      input.items.forEach((it, i) => {
        const qty = bought.get(it.orderItemId)
        if (qty === undefined) unknown[`items.${i}.orderItemId`] = 'This item is not part of the order'
        else if (open.has(it.orderItemId)) busy[`items.${i}.orderItemId`] = 'A return for this item is already open'
        else {
          const left = qty - (claimed.get(it.orderItemId) ?? 0)
          if (it.quantity > left) tooMany[`items.${i}.quantity`] = left === 0 ? 'Already returned' : `Only ${left} can be returned`
        }
      })
      if (Object.keys(unknown).length) throw new ApiException(400, 'VALIDATION', 'Please fix the highlighted fields', unknown)
      if (Object.keys(busy).length) throw new ApiException(409, 'RETURN_OPEN', 'A return for this item is already open', busy)
      if (Object.keys(tooMany).length) throw notReturnable('That is more than can be returned', tooMany)

      const created = await tx.returnRequest.create({
        data: { orderId: found.id, reason: input.reason, items: { create: input.items.map((i) => ({ orderItemId: i.orderItemId, quantity: i.quantity })) } },
        select: { id: true, status: true },
      })
      await tx.orderEvent.create({ data: { orderId: found.id, status: order.status, note: 'Return requested', visibleToCustomer: true } })
      return created
    })
  }

  // ---------- Admin ----------

  async list(query: ReturnListQuery): Promise<ReturnPage> {
    const filters: Prisma.ReturnRequestWhereInput[] = []
    if (query.q) {
      const contains = { contains: query.q, mode: 'insensitive' as const }
      const or: Prisma.ReturnRequestWhereInput[] = [
        { order: { number: contains } },
        { order: { shipName: contains } },
        { order: { customer: { name: contains } } },
        { items: { some: { orderItem: { sku: contains } } } },
      ]
      const digits = phoneDigits(query.q)
      if (digits) or.push({ order: { shipPhone: { contains: digits } } }, { order: { customer: { phone: { contains: digits } } } })
      filters.push({ OR: or })
    }
    const where: Prisma.ReturnRequestWhereInput = { AND: [...filters, ...(query.status ? [{ status: query.status }] : [])] }
    const sort = parseSort(query.sort, RETURN_SORTS, { field: 'createdAt', dir: 'desc' })
    const [total, rows, grouped] = await Promise.all([
      this.db.returnRequest.count({ where }),
      this.db.returnRequest.findMany({ where, orderBy: [{ [sort.field]: sort.dir }, { id: sort.dir }], ...skipTake(query), include: returnInclude }),
      this.db.returnRequest.groupBy({ by: ['status'], where: { AND: filters }, _count: { _all: true } }),
    ])
    const counts = Object.fromEntries(RETURN_STATUSES.map((s) => [s, 0])) as Record<ReturnStatus, number>
    for (const g of grouped) counts[g.status] = g._count._all
    return { ...pageOf(rows.map(toDto), total, query), counts }
  }

  async get(id: string): Promise<ReturnDto> {
    const row = await this.db.returnRequest.findUnique({ where: { id }, include: returnInclude })
    if (!row) throw notFound('Return')
    return toDto(row)
  }

  approve(id: string, input: Decision, actor: SessionUser): Promise<ReturnDto> {
    return this.step(id, actor, { from: ['REQUESTED'], to: 'APPROVED', action: 'approved', note: input.note, event: 'Return approved' })
  }

  reject(id: string, input: Decision, actor: SessionUser): Promise<ReturnDto> {
    return this.step(id, actor, { from: ['REQUESTED', 'APPROVED'], to: 'REJECTED', action: 'rejected', note: input.note, event: 'Return rejected' })
  }

  async receive(id: string, input: Receive, actor: SessionUser): Promise<ReturnDto> {
    const current = await this.db.returnRequest.findUnique({ where: { id }, select: { items: { select: { id: true } } } })
    if (!current) throw notFound('Return')
    const own = new Set(current.items.map((i) => i.id))
    const fields: Record<string, string> = {}
    input.items.forEach((it, i) => {
      if (!own.has(it.returnItemId)) fields[`items.${i}.returnItemId`] = 'This item is not part of the return'
    })
    if (Object.keys(fields).length) throw new ApiException(400, 'VALIDATION', 'Please fix the highlighted fields', fields)

    return this.step(id, actor, {
      from: ['APPROVED'],
      to: 'RECEIVED',
      action: 'received',
      note: input.note,
      event: 'Return received',
      after: async (tx, orderId) => {
        for (const it of input.items) await tx.returnItem.update({ where: { id: it.returnItemId }, data: { restock: it.restock } })
        const items = await tx.returnItem.findMany({
          where: { returnId: id, restock: true },
          include: { orderItem: { select: { variantId: true, unitCost: true } } },
        })
        // Runs once: only the request that moved APPROVED → RECEIVED gets here
        for (const it of items.sort((a, b) => (a.orderItem.variantId < b.orderItem.variantId ? -1 : 1))) {
          await this.stock.move(tx, {
            variantId: it.orderItem.variantId,
            type: 'RETURN',
            quantity: it.quantity,
            unitCost: it.orderItem.unitCost,
            note: 'Customer return',
            userId: actor.id,
            refs: { orderId, returnId: id },
          })
        }
        return { restocked: items.map((i) => ({ returnItemId: i.id, quantity: i.quantity })) }
      },
    })
  }

  async refund(id: string, input: Refund, actor: SessionUser): Promise<ReturnDto> {
    const head = await this.db.returnRequest.findUnique({ where: { id }, select: { orderId: true } })
    if (!head) throw notFound('Return')
    const orderId = head.orderId
    await this.db.$transaction(
      async (tx) => {
        await lockOrder(tx, orderId)
        const r = await tx.returnRequest.findUniqueOrThrow({ where: { id }, select: { status: true } })
        if (r.status !== 'RECEIVED') throw badStatus(r.status, 'refunded')
        const order = await tx.order.findUniqueOrThrow({
          where: { id: orderId },
          select: {
            status: true,
            total: true,
            paymentStatus: true,
            items: { select: { id: true, quantity: true } },
            returns: { where: { status: 'REFUNDED' }, select: { refundAmount: true } },
          },
        })
        const earlier = order.returns.reduce((sum, x) => sum + x.refundAmount, 0)
        const left = Math.max(0, paidOf(order) - earlier)
        if (input.amount > left) {
          const message = left === 0 ? 'Nothing is left to refund on this order' : `At most ${formatPKR(left)} can be refunded on this order`
          throw new ApiException(400, 'REFUND_TOO_HIGH', message, { amount: message })
        }
        const { count } = await tx.returnRequest.updateMany({
          where: { id, status: 'RECEIVED' },
          data: { status: 'REFUNDED', refundAmount: input.amount, resolvedAt: new Date() },
        })
        if (count !== 1) throw badStatus('REFUNDED', 'refunded')
        await tx.orderEvent.create({
          data: { orderId, status: order.status, note: withNote(`Refund of ${formatPKR(input.amount)} issued`, input.note), visibleToCustomer: true, userId: actor.id },
        })

        // Everything bought is now returned and refunded → the order itself is RETURNED / REFUNDED
        const refundedUnits = await tx.returnItem.groupBy({
          by: ['orderItemId'],
          where: { return: { orderId, status: 'REFUNDED' } },
          _sum: { quantity: true },
        })
        const units = new Map(refundedUnits.map((u) => [u.orderItemId, u._sum.quantity ?? 0]))
        const allBack = order.items.every((i) => (units.get(i.id) ?? 0) >= i.quantity)
        if (allBack) {
          const moved = await tx.order.updateMany({ where: { id: orderId, status: 'DELIVERED' }, data: { status: 'RETURNED', paymentStatus: 'REFUNDED' } })
          if (moved.count === 1) {
            await tx.orderEvent.create({ data: { orderId, status: 'RETURNED', note: 'All items returned and refunded', visibleToCustomer: true, userId: actor.id } })
          }
        }
        await audit(tx, actor, 'return.refunded', 'ReturnRequest', id, { orderId, amount: input.amount, orderReturned: allBack, ...(input.note ? { note: input.note } : {}) })
      },
      { maxWait: 10_000, timeout: 20_000 },
    )
    await this.mailer.returnUpdate(orderId, 'REFUNDED', { amount: input.amount, note: input.note })
    return this.get(id)
  }

  /** One guarded status step: event on the order, audit row, shopper email. */
  private async step(
    id: string,
    actor: SessionUser,
    s: {
      from: ReturnStatus[]
      to: ReturnEmailStep
      action: string
      note: string | undefined
      event: string
      after?: (tx: Tx, orderId: string) => Promise<Prisma.InputJsonObject>
    },
  ): Promise<ReturnDto> {
    const orderId = await this.db.$transaction(
      async (tx) => {
        const r = await tx.returnRequest.findUnique({ where: { id }, select: { status: true, orderId: true } })
        if (!r) throw notFound('Return')
        const resolved = s.to === 'REJECTED'
        // Guarded: two admins pressing the same button cannot both apply it (or restock twice)
        const { count } = await tx.returnRequest.updateMany({
          where: { id, status: { in: s.from } },
          data: { status: s.to, ...(resolved ? { resolvedAt: new Date() } : {}) },
        })
        if (count !== 1) {
          const now = await tx.returnRequest.findUnique({ where: { id }, select: { status: true } })
          throw badStatus(now?.status ?? r.status, s.action)
        }
        const extra = s.after ? await s.after(tx, r.orderId) : {}
        const order = await tx.order.findUniqueOrThrow({ where: { id: r.orderId }, select: { status: true } })
        await tx.orderEvent.create({ data: { orderId: r.orderId, status: order.status, note: withNote(s.event, s.note), visibleToCustomer: true, userId: actor.id } })
        await audit(tx, actor, `return.${s.action}`, 'ReturnRequest', id, { orderId: r.orderId, from: r.status, ...(s.note ? { note: s.note } : {}), ...extra })
        return r.orderId
      },
      { maxWait: 10_000, timeout: 20_000 },
    )
    await this.mailer.returnUpdate(orderId, s.to, { note: s.note })
    return this.get(id)
  }
}

function withNote(text: string, note: string | undefined): string {
  return note ? `${text}. ${note}` : text
}
