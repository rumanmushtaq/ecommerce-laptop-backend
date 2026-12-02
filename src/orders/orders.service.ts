import { Injectable } from '@nestjs/common'
import type { OrderStatus, Prisma } from '@prisma/client'
import type { z } from 'zod'
import { ORDER_STATUSES, ORDER_STATUS_LABELS, ORDER_TRANSITIONS, can, canMoveOrder } from '../shared'
import type { OrderDetail, OrderListItem, Page, SessionUser, orderListQuerySchema, orderNoteSchema, orderStatusUpdateSchema } from '../shared'
import { notFound } from '../catalog/errors'
import { ApiException } from '../common/api-exception'
import { audit } from '../common/audit'
import { pageOf, parseSort, skipTake } from '../common/list'
import { StockService } from '../inventory/stock.service'
import { PrismaService } from '../prisma/prisma.service'
import type { OrderEmailStatus } from '../mail/order-templates'
import { orderListSelect, orderSearchWhere, pktDayStart, toOrderListItem } from './order-common'
import { OrderMailer } from './order-mailer'

type OrderListQuery = z.output<typeof orderListQuerySchema>
type OrderStatusUpdate = z.output<typeof orderStatusUpdateSchema>
type OrderNote = z.output<typeof orderNoteSchema>

export type OrderPage = Page<OrderListItem> & { counts: Record<OrderStatus, number> }

const ORDER_SORTS = ['createdAt', 'total', 'number'] as const
const EMAIL_ON: OrderStatus[] = ['CONFIRMED', 'SHIPPED', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED']
/** Cash is collected by the rider, so it can only be marked received once the parcel has left. */
const PAYABLE: OrderStatus[] = ['SHIPPED', 'OUT_FOR_DELIVERY', 'DELIVERED']
/** Returned units: the items are back with us (received) or refunded. */
const BACK_WITH_US = new Set(['RECEIVED', 'REFUNDED'])

const detailInclude = {
  customer: { select: { id: true, name: true, phone: true, email: true, passwordHash: true, _count: { select: { orders: true } } } },
  items: {
    orderBy: { id: 'asc' },
    include: { returnItems: { select: { quantity: true, restock: true, return: { select: { status: true } } } } },
  },
  events: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], include: { user: { select: { id: true, name: true } } } },
  returns: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true, status: true, refundAmount: true, createdAt: true } },
  discountCode: { select: { code: true } },
} satisfies Prisma.OrderInclude

type DetailRow = Prisma.OrderGetPayload<{ include: typeof detailInclude }>

export const badTransition = (from: OrderStatus, to: OrderStatus) =>
  new ApiException(409, 'BAD_TRANSITION', `An order that is ${ORDER_STATUS_LABELS[from].toLowerCase()} cannot be moved to ${ORDER_STATUS_LABELS[to].toLowerCase()}`)

/**
 * Profit kept on the order (costs.view only): goods revenue after discount, minus the cost of the goods,
 * minus refunds, plus the cost of returned goods that went back into stock. Delivery fees are left out
 * (they pay the courier). A cancelled order made nothing.
 */
function profitOf(o: DetailRow): number {
  if (o.status === 'CANCELLED') return 0
  let cogs = 0
  let restocked = 0
  for (const i of o.items) {
    cogs += i.unitCost * i.quantity
    for (const r of i.returnItems) if (r.restock && BACK_WITH_US.has(r.return.status)) restocked += i.unitCost * r.quantity
  }
  const refunded = o.returns.reduce((sum, r) => sum + (r.status === 'REFUNDED' ? r.refundAmount : 0), 0)
  return o.subtotal - o.discountTotal - cogs - refunded + restocked
}

export function toOrderDetail(o: DetailRow, actor: SessionUser): OrderDetail {
  const showCosts = can(actor.role, 'costs.view')
  return {
    id: o.id,
    number: o.number,
    status: o.status,
    paymentStatus: o.paymentStatus,
    allowedNext: [...ORDER_TRANSITIONS[o.status]],
    customer: {
      id: o.customer.id,
      name: o.customer.name,
      phone: o.customer.phone,
      email: o.customer.email,
      orderCount: o.customer._count.orders,
      hasAccount: o.customer.passwordHash !== null,
    },
    shipping: {
      name: o.shipName,
      phone: o.shipPhone,
      email: o.shipEmail,
      address: o.shipAddress,
      city: o.shipCity,
      province: o.shipProvince,
      postalCode: o.shipPostalCode,
    },
    customerNote: o.customerNote,
    courier: o.courier,
    trackingNumber: o.trackingNumber,
    items: o.items.map((i) => ({
      id: i.id,
      variantId: i.variantId,
      productName: i.productName,
      variantName: i.variantName,
      sku: i.sku,
      image: i.imageUrl,
      unitPrice: i.unitPrice,
      quantity: i.quantity,
      lineTotal: i.lineTotal,
      returnedQuantity: i.returnItems.reduce((sum, r) => sum + (BACK_WITH_US.has(r.return.status) ? r.quantity : 0), 0),
      ...(showCosts ? { unitCost: i.unitCost } : {}),
    })),
    subtotal: o.subtotal,
    discount: o.discountTotal,
    discountCode: o.discountCode?.code ?? null,
    shippingFee: o.shippingFee,
    total: o.total,
    ...(showCosts ? { profit: profitOf(o) } : {}),
    events: o.events.map((e) => ({
      id: e.id,
      status: e.status,
      note: e.note,
      visibleToCustomer: e.visibleToCustomer,
      by: e.user,
      at: e.createdAt.toISOString(),
    })),
    returns: o.returns.map((r) => ({ id: r.id, status: r.status, refundAmount: r.refundAmount, createdAt: r.createdAt.toISOString() })),
    createdAt: o.createdAt.toISOString(),
    updatedAt: o.updatedAt.toISOString(),
  }
}

/** Admin orders: list with status tabs, detail, status moves, notes and the COD payment. */
@Injectable()
export class OrdersService {
  constructor(
    private readonly db: PrismaService,
    private readonly stock: StockService,
    private readonly mailer: OrderMailer,
  ) {}

  async list(query: OrderListQuery): Promise<OrderPage> {
    const filters: Prisma.OrderWhereInput[] = []
    if (query.paymentStatus) filters.push({ paymentStatus: query.paymentStatus })
    if (query.customerId) filters.push({ customerId: query.customerId })
    if (query.from) filters.push({ createdAt: { gte: pktDayStart(query.from) } })
    if (query.to) filters.push({ createdAt: { lt: pktDayStart(query.to, 1) } })
    if (query.hasReturn !== undefined) filters.push({ returns: query.hasReturn ? { some: {} } : { none: {} } })
    if (query.q) filters.push(orderSearchWhere(query.q))
    const where: Prisma.OrderWhereInput = { AND: [...filters, ...(query.status ? [{ status: query.status }] : [])] }

    const sort = parseSort(query.sort, ORDER_SORTS, { field: 'createdAt', dir: 'desc' })
    const [total, rows, grouped] = await Promise.all([
      this.db.order.count({ where }),
      this.db.order.findMany({ where, orderBy: [{ [sort.field]: sort.dir }, { id: sort.dir }], ...skipTake(query), select: orderListSelect }),
      // Tab counts follow every filter except the status itself
      this.db.order.groupBy({ by: ['status'], where: { AND: filters }, _count: { _all: true } }),
    ])
    const counts = Object.fromEntries(ORDER_STATUSES.map((s) => [s, 0])) as Record<OrderStatus, number>
    for (const g of grouped) counts[g.status] = g._count._all
    return { ...pageOf(rows.map(toOrderListItem), total, query), counts }
  }

  async detail(id: string, actor: SessionUser): Promise<OrderDetail> {
    const row = await this.db.order.findUnique({ where: { id }, include: detailInclude })
    if (!row) throw notFound('Order')
    return toOrderDetail(row, actor)
  }

  async updateStatus(id: string, input: OrderStatusUpdate, actor: SessionUser): Promise<OrderDetail> {
    const current = await this.db.order.findUnique({
      where: { id },
      select: { status: true, discountCodeId: true, number: true, items: { select: { variantId: true, quantity: true } } },
    })
    if (!current) throw notFound('Order')
    const from = current.status
    const to = input.status
    if (!canMoveOrder(from, to)) throw badTransition(from, to)

    await this.db.$transaction(
      async (tx) => {
        const data: Prisma.OrderUpdateManyMutationInput = { status: to }
        if (to === 'SHIPPED') {
          data.courier = input.courier
          data.trackingNumber = input.trackingNumber
        }
        if (to === 'DELIVERED') data.deliveredAt = new Date()
        // Guarded: if another admin moved the order first, this move no longer applies
        const { count } = await tx.order.updateMany({ where: { id, status: from }, data })
        if (count !== 1) {
          const now = await tx.order.findUnique({ where: { id }, select: { status: true } })
          throw badTransition(now?.status ?? from, to)
        }

        if (to === 'CANCELLED') {
          // Runs once: CANCELLED is final and only the request that won the guarded update gets here
          const items = [...current.items].sort((a, b) => (a.variantId < b.variantId ? -1 : a.variantId > b.variantId ? 1 : 0))
          for (const item of items) {
            await this.stock.move(tx, {
              variantId: item.variantId,
              type: 'CANCEL_RESTOCK',
              quantity: item.quantity,
              note: `Order ${current.number} cancelled`,
              userId: actor.id,
              refs: { orderId: id },
            })
          }
          if (current.discountCodeId) {
            await tx.$executeRaw`UPDATE "DiscountCode" SET "usedCount" = "usedCount" - 1 WHERE "id" = ${current.discountCodeId} AND "usedCount" > 0`
          }
        }

        // The status step always shows on the shopper's timeline; a private note is kept as its own internal event.
        await tx.orderEvent.create({
          data: { orderId: id, status: to, note: input.visibleToCustomer ? (input.note ?? null) : null, visibleToCustomer: true, userId: actor.id },
        })
        if (input.note && !input.visibleToCustomer) {
          await tx.orderEvent.create({ data: { orderId: id, status: to, note: input.note, visibleToCustomer: false, userId: actor.id } })
        }
        await audit(tx, actor, 'order.status', 'Order', id, {
          from,
          to,
          ...(input.note ? { note: input.note } : {}),
          ...(to === 'SHIPPED' ? { courier: input.courier ?? null, trackingNumber: input.trackingNumber ?? null } : {}),
        })
      },
      { maxWait: 10_000, timeout: 20_000 },
    )

    if (EMAIL_ON.includes(to)) {
      await this.mailer.status(id, to as OrderEmailStatus, {
        courier: input.courier,
        trackingNumber: input.trackingNumber,
        note: input.visibleToCustomer ? input.note : null,
      })
    }
    return this.detail(id, actor)
  }

  async addNote(id: string, input: OrderNote, actor: SessionUser): Promise<OrderDetail> {
    await this.db.$transaction(async (tx) => {
      const order = await tx.order.findUnique({ where: { id }, select: { status: true } })
      if (!order) throw notFound('Order')
      await tx.orderEvent.create({ data: { orderId: id, status: order.status, note: input.note, visibleToCustomer: input.visibleToCustomer, userId: actor.id } })
      await audit(tx, actor, 'order.note', 'Order', id, { note: input.note, visibleToCustomer: input.visibleToCustomer })
    })
    return this.detail(id, actor)
  }

  /** UNPAID → PAID once the rider has the parcel (SHIPPED, OUT_FOR_DELIVERY or DELIVERED). */
  async markPaid(id: string, actor: SessionUser): Promise<OrderDetail> {
    await this.db.$transaction(async (tx) => {
      const { count } = await tx.order.updateMany({
        where: { id, paymentStatus: 'UNPAID', status: { in: PAYABLE } },
        data: { paymentStatus: 'PAID' },
      })
      const order = await tx.order.findUnique({ where: { id }, select: { status: true, paymentStatus: true } })
      if (!order) throw notFound('Order')
      if (count !== 1) {
        const message =
          order.paymentStatus !== 'UNPAID'
            ? `Payment is already ${order.paymentStatus.toLowerCase()}`
            : 'Payment can be marked received only once the order has shipped'
        throw new ApiException(409, 'BAD_PAYMENT', message)
      }
      await tx.orderEvent.create({ data: { orderId: id, status: order.status, note: 'Payment received', visibleToCustomer: false, userId: actor.id } })
      await audit(tx, actor, 'order.payment', 'Order', id, { paymentStatus: 'PAID' })
    })
    return this.detail(id, actor)
  }

  /** A customer's orders for the customer page (newest first). */
  async forCustomer(customerId: string, take = 100): Promise<OrderListItem[]> {
    const rows = await this.db.order.findMany({
      where: { customerId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take,
      select: orderListSelect,
    })
    return rows.map(toOrderListItem)
  }
}
