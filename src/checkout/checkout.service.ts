import { HttpException, Injectable } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import type { DiscountCode } from '@prisma/client'
import { z } from 'zod'
import { formatPKR } from '../shared'
import type { ApiErrorBody, CheckoutQuote, CheckoutResult, SessionCustomer, checkoutSchema } from '../shared'
import { ApiException } from '../common/api-exception'
import { StockService } from '../inventory/stock.service'
import { OrderMailer } from '../orders/order-mailer'
import { PrismaService } from '../prisma/prisma.service'
import { BagService, MAX_PER_LINE } from '../store/bag.service'

export type CheckoutData = z.output<typeof checkoutSchema>
export type QuoteData = Pick<CheckoutData, 'lines' | 'promoCode'>
type Client = Prisma.TransactionClient

/** Defaults when SiteContent "shipping" is missing or broken: Rs 500 flat, free over Rs 100,000. */
export const DEFAULT_SHIPPING = { flatFee: 500_00, freeOver: 100_000_00 }
const shippingContentSchema = z.object({
  flatFee: z.number().int().min(0).catch(DEFAULT_SHIPPING.flatFee),
  freeOver: z.number().int().min(0).catch(DEFAULT_SHIPPING.freeOver),
})

type PromoCheck = { ok: true; code: DiscountCode; discount: number } | { ok: false; reason: string }

interface Priced {
  quote: CheckoutQuote
  /** `lines.N.quantity` → why that line cannot be bought as asked */
  shortages: Record<string, string>
  promo: PromoCheck | null
}

const invalidPromo = (reason: string) => new ApiException(400, 'INVALID_PROMO', reason, { promoCode: reason })

/** A 409 whose body also carries the fresh quote, so the website can show what changed. */
function conflictWithQuote(code: string, message: string, quote: CheckoutQuote, fields?: Record<string, string>): HttpException {
  const body: ApiErrorBody & { quote: CheckoutQuote } = { statusCode: 409, code, message, ...(fields ? { fields } : {}), quote }
  return new HttpException(body, 409)
}

export function promoDescription(code: Pick<DiscountCode, 'type' | 'value' | 'minSubtotal'>): string {
  const off = code.type === 'PERCENT' ? `${code.value}% off` : `${formatPKR(code.value)} off`
  return code.minSubtotal > 0 ? `${off} orders of ${formatPKR(code.minSubtotal)} or more` : off
}

/** Why a code cannot be used right now (null when it can), in the order a shopper would want to hear it. */
export function promoProblem(code: DiscountCode | null, subtotal: number, now = new Date()): string | null {
  if (!code) return 'This promo code does not exist'
  if (!code.active) return 'This promo code is no longer active'
  if (code.startsAt && code.startsAt > now) return 'This promo code is not active yet'
  if (code.endsAt && code.endsAt <= now) return 'This promo code has expired'
  if (code.maxUses !== null && code.usedCount >= code.maxUses) return 'This promo code has been fully used'
  if (subtotal < code.minSubtotal) return `Spend at least ${formatPKR(code.minSubtotal)} to use this promo code`
  return null
}

export function discountFor(code: Pick<DiscountCode, 'type' | 'value'>, subtotal: number): number {
  return code.type === 'PERCENT' ? Math.floor((subtotal * code.value) / 100) : Math.min(code.value, subtotal)
}

/** Cash-on-delivery checkout: one transaction per order, prices and stock read under row locks. */
@Injectable()
export class CheckoutService {
  constructor(
    private readonly db: PrismaService,
    private readonly bag: BagService,
    private readonly stock: StockService,
    private readonly mailer: OrderMailer,
  ) {}

  /** Prices the bag as it can be bought right now (lines cut to what is in stock; unavailable lines left out). */
  async quote(input: QuoteData): Promise<CheckoutQuote> {
    const priced = await this.price(this.db, input)
    if (priced.promo && !priced.promo.ok) throw invalidPromo(priced.promo.reason)
    return priced.quote
  }

  async checkout(input: CheckoutData, shopper: SessionCustomer | undefined): Promise<CheckoutResult> {
    const variantIds = [...new Set(input.lines.map((l) => l.variantId))].sort()
    const created = await this.db.$transaction(
      async (tx) => {
        // Lock every variant in a stable order (two bags with the same items can never deadlock), then price
        // under the locks: nobody can sell, restock or reprice these variants until this order commits.
        const locked = await tx.$queryRaw<{ id: string; costPrice: number }[]>`
          SELECT "id", "costPrice" FROM "Variant" WHERE "id" IN (${Prisma.join(variantIds)}) ORDER BY "id" FOR UPDATE`
        const costOf = new Map(locked.map((v) => [v.id, v.costPrice]))
        const { quote, shortages, promo } = await this.price(tx, input)

        if (Object.keys(shortages).length > 0) {
          throw conflictWithQuote('OUT_OF_STOCK', 'Some items are not available in the quantity you chose', quote, shortages)
        }
        if (promo && !promo.ok) throw invalidPromo(promo.reason)
        if (quote.total !== input.expectedTotal) {
          throw conflictWithQuote('PRICE_CHANGED', 'Prices or delivery changed since you last looked. Please check the new total', quote)
        }

        if (promo?.ok) {
          // Guarded: the row lock makes a parallel checkout wait, then re-check the limit — the last use is taken once.
          const taken = await tx.$executeRaw`
            UPDATE "DiscountCode" SET "usedCount" = "usedCount" + 1
            WHERE "id" = ${promo.code.id} AND "active" AND ("maxUses" IS NULL OR "usedCount" < "maxUses")
              AND ("startsAt" IS NULL OR "startsAt" <= NOW()) AND ("endsAt" IS NULL OR "endsAt" > NOW())`
          if (taken !== 1) throw invalidPromo('This promo code has been fully used')
        }

        const customerId = shopper?.id ?? (await this.guestCustomerId(tx, input))
        const [{ n }] = await tx.$queryRaw<{ n: bigint }[]>`SELECT nextval('"Order_number_seq"') AS "n"`
        const number = `NX-${n}`
        const order = await tx.order.create({
          data: {
            number,
            customerId,
            subtotal: quote.subtotal,
            discountTotal: quote.discount,
            shippingFee: quote.shippingFee,
            total: quote.total,
            discountCodeId: promo?.ok ? promo.code.id : null,
            shipName: input.name,
            shipPhone: input.phone,
            shipEmail: input.email ?? null,
            shipAddress: input.address,
            shipCity: input.city,
            shipProvince: input.province,
            shipPostalCode: input.postalCode ?? null,
            customerNote: input.note ?? null,
            items: {
              create: quote.lines.map((l) => ({
                variantId: l.variantId,
                productName: l.productName,
                variantName: l.variantName,
                sku: l.sku,
                imageUrl: l.image,
                unitPrice: l.price,
                unitCost: costOf.get(l.variantId) ?? 0,
                quantity: l.quantity,
                lineTotal: l.lineTotal,
              })),
            },
            events: { create: { status: 'PENDING', note: 'Order placed', visibleToCustomer: true } },
          },
          select: { id: true, number: true, total: true, customerId: true },
        })
        for (const line of [...quote.lines].sort((a, b) => (a.variantId < b.variantId ? -1 : 1))) {
          await this.stock.move(tx, {
            variantId: line.variantId,
            type: 'SALE',
            quantity: -line.quantity,
            note: `Order ${number}`,
            refs: { orderId: order.id },
          })
        }
        return order
      },
      { maxWait: 10_000, timeout: 20_000 },
    )

    if (!shopper && input.email) await this.fillGuestEmail(created.customerId, input.email)
    await this.mailer.placed(created.id)
    return {
      number: created.number,
      total: created.total,
      trackUrl: `/track?${new URLSearchParams({ number: created.number, phone: input.phone }).toString()}`,
    }
  }

  /** The guest's customer row by phone, created when new. ON CONFLICT: two first orders from one phone share a row. */
  private async guestCustomerId(tx: Client, input: CheckoutData): Promise<string> {
    const existing = await tx.customer.findUnique({ where: { phone: input.phone }, select: { id: true } })
    if (existing) return existing.id
    await tx.customer.createMany({ data: [{ name: input.name, phone: input.phone }], skipDuplicates: true })
    const row = await tx.customer.findUniqueOrThrow({ where: { phone: input.phone }, select: { id: true } })
    return row.id
  }

  /** Best effort, after the order committed: only an empty email, and only when no other customer has it. */
  private async fillGuestEmail(customerId: string, email: string): Promise<void> {
    try {
      await this.db.$executeRaw`
        UPDATE "Customer" SET "email" = ${email}, "updatedAt" = NOW()
        WHERE "id" = ${customerId} AND "email" IS NULL AND NOT EXISTS (SELECT 1 FROM "Customer" WHERE "email" = ${email})`
    } catch {
      // Another customer took that email at the same moment: the order still has it as shipEmail.
    }
  }

  private async shipping(client: Client): Promise<{ flatFee: number; freeOver: number }> {
    const row = await client.siteContent.findUnique({ where: { key: 'shipping' } })
    const parsed = shippingContentSchema.safeParse(row?.value ?? {})
    return parsed.success ? parsed.data : DEFAULT_SHIPPING
  }

  private async price(client: Client, input: QuoteData): Promise<Priced> {
    const bag = await this.bag.quote({ lines: input.lines }, client)
    const requested = new Map<string, number>()
    for (const l of input.lines) requested.set(l.variantId, (requested.get(l.variantId) ?? 0) + l.quantity)

    const shortages: Record<string, string> = {}
    const lines: CheckoutQuote['lines'] = []
    for (const b of bag.lines) {
      const want = requested.get(b.variantId) ?? 0
      const index = input.lines.findIndex((l) => l.variantId === b.variantId)
      const field = `lines.${index}.quantity`
      if (b.status === 'unavailable') shortages[field] = 'This item is no longer available'
      else if (b.available === 0) shortages[field] = 'Out of stock'
      else if (want > b.available) {
        shortages[field] = b.available === MAX_PER_LINE && want > MAX_PER_LINE ? `At most ${MAX_PER_LINE} per order` : `Only ${b.available} left`
      }
      if (b.quantity > 0) {
        lines.push({
          variantId: b.variantId,
          productName: b.productName,
          variantName: b.variantName,
          sku: b.sku,
          image: b.image,
          price: b.price,
          quantity: b.quantity,
          lineTotal: b.price * b.quantity,
        })
      }
    }
    const subtotal = lines.reduce((sum, l) => sum + l.lineTotal, 0)

    let promo: PromoCheck | null = null
    if (input.promoCode) {
      const code = await client.discountCode.findUnique({ where: { code: input.promoCode } })
      const problem = promoProblem(code, subtotal)
      promo = problem || !code ? { ok: false, reason: problem ?? 'This promo code does not exist' } : { ok: true, code, discount: discountFor(code, subtotal) }
    }
    const discount = promo?.ok ? promo.discount : 0
    const afterDiscount = subtotal - discount
    const { flatFee, freeOver } = await this.shipping(client)
    const shippingFee = lines.length === 0 || afterDiscount >= freeOver ? 0 : flatFee
    return {
      quote: {
        lines,
        subtotal,
        discount,
        shippingFee,
        total: afterDiscount + shippingFee,
        promo: promo?.ok ? { code: promo.code.code, description: promoDescription(promo.code) } : null,
        freeShippingGap: shippingFee > 0 ? freeOver - afterDiscount : 0,
      },
      shortages,
      promo,
    }
  }
}
