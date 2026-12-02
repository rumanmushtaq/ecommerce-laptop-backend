import { Injectable } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import type { z } from 'zod'
import { can } from '../shared'
import type { InventoryRow, Page, SessionUser, StockMovementDto, inventoryQuerySchema, stockAdjustmentSchema } from '../shared'
import { audit } from '../common/audit'
import { ApiException } from '../common/api-exception'
import { pageOf, parseSort, skipTake } from '../common/list'
import { PrismaService } from '../prisma/prisma.service'
import { StockService } from './stock.service'

type InventoryQuery = z.output<typeof inventoryQuerySchema>
type Adjustment = z.output<typeof stockAdjustmentSchema>

const INVENTORY_SORTS = ['name', 'sku', 'stock', 'updatedAt'] as const

const rowSelect = {
  id: true,
  sku: true,
  name: true,
  stock: true,
  lowStockAt: true,
  active: true,
  costPrice: true,
  updatedAt: true,
  images: { select: { url: true }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }], take: 1 },
  product: {
    select: {
      id: true,
      name: true,
      subcategory: { select: { category: { select: { name: true } } } },
      images: { select: { url: true }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }], take: 1 },
    },
  },
} satisfies Prisma.VariantSelect

type RowData = Prisma.VariantGetPayload<{ select: typeof rowSelect }>

function toRow(v: RowData, showCosts: boolean): InventoryRow {
  return {
    variantId: v.id,
    sku: v.sku,
    variantName: v.name,
    productId: v.product.id,
    productName: v.product.name,
    category: v.product.subcategory.category.name,
    image: v.images[0]?.url ?? v.product.images[0]?.url ?? null,
    stock: v.stock,
    lowStockAt: v.lowStockAt,
    // Inactive variants are not for sale, so they are never "low"
    lowStock: v.active && v.stock <= v.lowStockAt,
    ...(showCosts ? { costPrice: v.costPrice } : {}),
    updatedAt: v.updatedAt.toISOString(),
  }
}

@Injectable()
export class InventoryService {
  constructor(
    private readonly db: PrismaService,
    private readonly stock: StockService,
  ) {}

  async list(query: InventoryQuery, viewer: SessionUser): Promise<Page<InventoryRow>> {
    const and: Prisma.VariantWhereInput[] = [{ product: { status: { not: 'ARCHIVED' } } }]
    if (query.q) {
      const contains = { contains: query.q, mode: 'insensitive' as const }
      and.push({ OR: [{ sku: contains }, { name: contains }, { product: { name: contains } }, { product: { brand: { name: contains } } }] })
    }
    if (query.categoryId) and.push({ product: { subcategory: { categoryId: query.categoryId } } })
    if (query.lowStock === true) and.push({ active: true, stock: { lte: this.db.variant.fields.lowStockAt } })
    if (query.lowStock === false) and.push({ OR: [{ active: false }, { stock: { gt: this.db.variant.fields.lowStockAt } }] })
    const where: Prisma.VariantWhereInput = { AND: and }

    const sort = parseSort(query.sort, INVENTORY_SORTS, { field: 'name', dir: 'asc' })
    const orderBy: Prisma.VariantOrderByWithRelationInput[] =
      sort.field === 'name'
        ? [{ product: { name: sort.dir } }, { sortOrder: 'asc' }]
        : [{ [sort.field]: sort.dir }, { product: { name: 'asc' } }]
    orderBy.push({ id: 'asc' })

    const [total, rows] = await Promise.all([
      this.db.variant.count({ where }),
      this.db.variant.findMany({ where, orderBy, ...skipTake(query), select: rowSelect }),
    ])
    const showCosts = can(viewer.role, 'costs.view')
    return pageOf(
      rows.map((r) => toRow(r, showCosts)),
      total,
      query,
    )
  }

  async adjust(input: Adjustment, actor: SessionUser): Promise<InventoryRow> {
    const row = await this.db.$transaction(async (tx) => {
      const result = await this.stock.move(tx, {
        variantId: input.variantId,
        type: 'ADJUSTMENT',
        quantity: input.quantity,
        note: input.note,
        userId: actor.id,
      })
      await audit(tx, actor, 'stock.adjust', 'Variant', input.variantId, {
        quantity: input.quantity,
        note: input.note,
        stock: result.stock,
        movementId: result.movementId,
      })
      return tx.variant.findUniqueOrThrow({ where: { id: input.variantId }, select: rowSelect })
    })
    return toRow(row, can(actor.role, 'costs.view'))
  }

  /** Newest first; `balance` is the stock right after each movement, counted back from the current stock. */
  async movements(variantId: string, query: { page: number; pageSize: number }, viewer: SessionUser): Promise<Page<StockMovementDto>> {
    const variant = await this.db.variant.findUnique({ where: { id: variantId }, select: { id: true } })
    if (!variant) throw new ApiException(404, 'NOT_FOUND', 'Product variant not found')
    const { skip, take } = skipTake(query)

    const [total, rows] = await Promise.all([
      this.db.stockMovement.count({ where: { variantId } }),
      this.db.$queryRaw<
        {
          id: string
          type: StockMovementDto['type']
          quantity: number
          unitCost: number | null
          note: string | null
          orderId: string | null
          purchaseId: string | null
          returnId: string | null
          userId: string | null
          userName: string | null
          createdAt: Date
          balance: number
        }[]
      >`
        SELECT m."id", m."type", m."quantity", m."unitCost", m."note", m."orderId", m."purchaseId", m."returnId",
               m."userId", u."name" AS "userName", m."createdAt",
               (v."stock" - COALESCE(SUM(m."quantity") OVER (
                 ORDER BY m."createdAt" DESC, m."id" DESC ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
               ), 0))::int AS "balance"
        FROM "StockMovement" m
        JOIN "Variant" v ON v."id" = m."variantId"
        LEFT JOIN "User" u ON u."id" = m."userId"
        WHERE m."variantId" = ${variantId}
        ORDER BY m."createdAt" DESC, m."id" DESC
        OFFSET ${skip} LIMIT ${take}`,
    ])

    // Reference numbers in two batched lookups (no per-row queries)
    const purchaseIds = [...new Set(rows.flatMap((r) => (r.purchaseId ? [r.purchaseId] : [])))]
    const orderIds = [...new Set(rows.flatMap((r) => (r.orderId ? [r.orderId] : [])))]
    const [purchases, orders] = await Promise.all([
      purchaseIds.length ? this.db.purchaseOrder.findMany({ where: { id: { in: purchaseIds } }, select: { id: true, number: true } }) : [],
      orderIds.length ? this.db.order.findMany({ where: { id: { in: orderIds } }, select: { id: true, number: true } }) : [],
    ])
    const numbers = new Map([...purchases, ...orders].map((r) => [r.id, r.number]))
    const showCosts = can(viewer.role, 'costs.view')

    const items: StockMovementDto[] = rows.map((r) => {
      let reference: StockMovementDto['reference'] = null
      if (r.orderId) reference = { kind: 'order', id: r.orderId, number: numbers.get(r.orderId) ?? null }
      else if (r.purchaseId) reference = { kind: 'purchase', id: r.purchaseId, number: numbers.get(r.purchaseId) ?? null }
      else if (r.returnId) reference = { kind: 'return', id: r.returnId, number: null }
      return {
        id: r.id,
        type: r.type,
        quantity: r.quantity,
        ...(showCosts ? { unitCost: r.unitCost } : {}),
        note: r.note,
        reference,
        by: r.userId ? { id: r.userId, name: r.userName ?? '' } : null,
        createdAt: r.createdAt.toISOString(),
        balance: Number(r.balance),
      }
    })
    return pageOf(items, total, query)
  }
}
