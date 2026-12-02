import { Injectable } from '@nestjs/common'
import type { Prisma } from '@prisma/client'
import type { BagQuoteInput, BagQuoteLine } from '../shared'
import { PrismaService } from '../prisma/prisma.service'

/** Most of one variant a shopper may buy at once. */
export const MAX_PER_LINE = 9

@Injectable()
export class BagService {
  constructor(private readonly db: PrismaService) {}

  /**
   * Prices every line from the database. Lines for the same variant are merged (first position kept).
   * Unavailable lines carry no product details: the variant may belong to a draft that was never public.
   * Checkout passes its transaction as `client` so prices and stock are read under its row locks.
   */
  async quote(input: BagQuoteInput, client: Prisma.TransactionClient = this.db): Promise<{ lines: BagQuoteLine[]; subtotal: number }> {
    const wanted = new Map<string, number>()
    for (const l of input.lines) wanted.set(l.variantId, (wanted.get(l.variantId) ?? 0) + l.quantity)
    if (wanted.size === 0) return { lines: [], subtotal: 0 }

    const variants = await client.variant.findMany({
      where: { id: { in: [...wanted.keys()] } },
      select: {
        id: true,
        sku: true,
        name: true,
        price: true,
        compareAtPrice: true,
        stock: true,
        active: true,
        images: { orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }], take: 1, select: { url: true } },
        product: {
          select: {
            slug: true,
            name: true,
            status: true,
            subcategory: { select: { active: true, category: { select: { active: true } } } },
            images: {
              where: { OR: [{ variantId: null }, { variant: { active: true } }] },
              orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
              take: 1,
              select: { url: true },
            },
          },
        },
      },
    })
    const byId = new Map(variants.map((v) => [v.id, v]))

    let subtotal = 0
    const lines = [...wanted].map(([variantId, requested]): BagQuoteLine => {
      const v = byId.get(variantId)
      const visible =
        v && v.active && v.product.status === 'ACTIVE' && v.product.subcategory.active && v.product.subcategory.category.active
      if (!v || !visible) {
        return {
          variantId,
          slug: '',
          productName: '',
          variantName: '',
          sku: '',
          image: null,
          price: 0,
          compareAtPrice: null,
          quantity: 0,
          available: 0,
          status: 'unavailable',
        }
      }
      const available = Math.min(Math.max(v.stock, 0), MAX_PER_LINE)
      const quantity = Math.min(requested, available)
      const status: BagQuoteLine['status'] = available === 0 ? 'out_of_stock' : requested > available ? 'reduced' : 'ok'
      subtotal += v.price * quantity
      return {
        variantId,
        slug: v.product.slug,
        productName: v.product.name,
        variantName: v.name,
        sku: v.sku,
        image: v.images[0]?.url ?? v.product.images[0]?.url ?? null,
        price: v.price,
        compareAtPrice: v.compareAtPrice,
        quantity,
        available,
        status,
      }
    })
    return { lines, subtotal }
  }
}
