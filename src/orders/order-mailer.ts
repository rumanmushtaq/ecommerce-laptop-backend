import { Injectable, Logger } from '@nestjs/common'
import { MailService } from '../mail/mail.service'
import { orderPlacedEmail, orderStatusEmail, returnUpdateEmail } from '../mail/order-templates'
import type { OrderEmailData, OrderEmailStatus, ReturnEmailStep } from '../mail/order-templates'
import type { RenderedEmail } from '../mail/templates'
import { PrismaService } from '../prisma/prisma.service'
import { trackUrl } from './order-common'

/**
 * Shopper emails for an order. Called after the change has committed; it reads what it needs, hands the
 * message to MailService without waiting for delivery, and swallows every error — an email can never
 * block or fail the request that caused it.
 */
@Injectable()
export class OrderMailer {
  private readonly logger = new Logger('OrderMail')

  constructor(
    private readonly db: PrismaService,
    private readonly mail: MailService,
  ) {}

  placed(orderId: string): Promise<void> {
    return this.deliver(orderId, (o) => orderPlacedEmail(o))
  }

  status(orderId: string, status: OrderEmailStatus, extra: { courier?: string | null; trackingNumber?: string | null; note?: string | null } = {}): Promise<void> {
    return this.deliver(orderId, (o) => orderStatusEmail(status, o, extra))
  }

  returnUpdate(orderId: string, step: ReturnEmailStep, extra: { amount?: number; note?: string | null } = {}): Promise<void> {
    return this.deliver(orderId, (o) => returnUpdateEmail(step, o, extra))
  }

  private async deliver(orderId: string, render: (o: OrderEmailData) => RenderedEmail): Promise<void> {
    try {
      const o = await this.db.order.findUnique({
        where: { id: orderId },
        include: { items: { orderBy: { id: 'asc' } }, customer: { select: { email: true } } },
      })
      if (!o) return
      const to = o.shipEmail ?? o.customer.email
      if (!to) return
      const email = render({
        number: o.number,
        name: o.shipName,
        trackUrl: trackUrl(o.number, o.shipPhone),
        items: o.items.map((i) => ({ productName: i.productName, variantName: i.variantName, quantity: i.quantity, lineTotal: i.lineTotal })),
        subtotal: o.subtotal,
        discount: o.discountTotal,
        shippingFee: o.shippingFee,
        total: o.total,
        shipTo: { address: o.shipAddress, city: o.shipCity, province: o.shipProvince },
      })
      void this.mail.send({ to, ...email })
    } catch (e) {
      this.logger.error(`Could not prepare the email for order ${orderId}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
}
