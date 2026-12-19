import { Injectable } from '@nestjs/common'
import type { Prisma } from '@prisma/client'
import type { ShopperOrder, TrackingView } from '../shared'
import { ApiException } from '../common/api-exception'
import { PrismaService } from '../prisma/prisma.service'
import { addressHint, claimedByItem, insideReturnWindow, orderNotFound } from './order-common'

const trackingInclude = {
  items: { orderBy: { id: 'asc' } },
  events: { where: { visibleToCustomer: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
  returns: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], include: { items: { select: { orderItemId: true, quantity: true } } } },
} satisfies Prisma.OrderInclude

type TrackingRow = Prisma.OrderGetPayload<{ include: typeof trackingInclude }>

/** What a shopper may see about one order: no costs, no internal notes, no admin names, only an address hint. */
export function toTrackingView(o: TrackingRow, now = new Date()): TrackingView {
  const returnable = insideReturnWindow(o, now)
  const claimed = claimedByItem(o.returns)
  const items = o.items.map((i) => ({
    id: i.id,
    productName: i.productName,
    variantName: i.variantName,
    image: i.imageUrl,
    quantity: i.quantity,
    unitPrice: i.unitPrice,
    lineTotal: i.lineTotal,
    returnableQuantity: returnable ? Math.max(0, i.quantity - (claimed.get(i.id) ?? 0)) : 0,
  }))
  return {
    number: o.number,
    status: o.status,
    paymentStatus: o.paymentStatus,
    placedAt: o.createdAt.toISOString(),
    courier: o.courier,
    trackingNumber: o.trackingNumber,
    events: o.events.map((e) => ({ status: e.status, note: e.note, at: e.createdAt.toISOString() })),
    items,
    subtotal: o.subtotal,
    discount: o.discountTotal,
    shippingFee: o.shippingFee,
    total: o.total,
    shipTo: { name: o.shipName, addressHint: addressHint(o.shipAddress), city: o.shipCity, province: o.shipProvince },
    canRequestReturn: returnable && items.some((i) => i.returnableQuantity > 0),
    returns: o.returns.map((r) => ({ id: r.id, status: r.status, createdAt: r.createdAt.toISOString(), refundAmount: r.refundAmount })),
  }
}

/** Public tracking (number + phone) and the signed-in shopper's own orders. */
@Injectable()
export class TrackingService {
  constructor(private readonly db: PrismaService) {}

  /** One lookup on (number, phone): a wrong number and a wrong phone take the same path to the same 404. */
  async track(number: string, phone: string): Promise<TrackingView> {
    const row = await this.db.order.findFirst({ where: { number, shipPhone: phone }, include: trackingInclude })
    if (!row) throw orderNotFound()
    return toTrackingView(row)
  }

  /**
   * The orders a signed-in shopper may see. Orders placed since the row became an account are theirs.
   * Older ones were placed as a guest with this phone, and a phone number alone proves nothing, so those
   * show only once the shopper has verified an email that matches the order's email.
   */
  private async visibleOrders(customerId: string): Promise<Prisma.OrderWhereInput> {
    const c = await this.db.customer.findUnique({
      where: { id: customerId },
      select: { registeredAt: true, createdAt: true, email: true, emailVerifiedAt: true },
    })
    if (!c) return { id: { in: [] } }
    const since = c.registeredAt ?? c.createdAt
    const or: Prisma.OrderWhereInput[] = [{ createdAt: { gte: since } }]
    if (c.email && c.emailVerifiedAt) or.push({ shipEmail: { equals: c.email, mode: 'insensitive' } })
    return { customerId, OR: or }
  }

  async shopperOrders(customerId: string): Promise<{ items: ShopperOrder[] }> {
    const rows = await this.db.order.findMany({
      where: await this.visibleOrders(customerId),
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: {
        number: true,
        status: true,
        total: true,
        createdAt: true,
        items: { orderBy: { id: 'asc' }, select: { productName: true, imageUrl: true, quantity: true } },
      },
    })
    return {
      items: rows.map((o) => ({
        number: o.number,
        status: o.status,
        total: o.total,
        itemCount: o.items.reduce((sum, i) => sum + i.quantity, 0),
        firstItem: o.items[0] ? { productName: o.items[0].productName, image: o.items[0].imageUrl } : null,
        placedAt: o.createdAt.toISOString(),
      })),
    }
  }

  /** Another shopper's order number answers exactly like a number that does not exist. */
  async shopperOrder(customerId: string, number: string): Promise<TrackingView> {
    const row = await this.db.order.findFirst({
      where: { AND: [{ number: number.trim().toUpperCase() }, await this.visibleOrders(customerId)] },
      include: trackingInclude,
    })
    if (!row) throw new ApiException(404, 'NOT_FOUND', 'Order not found')
    return toTrackingView(row)
  }
}
