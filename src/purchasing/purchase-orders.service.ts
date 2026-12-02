import { Injectable } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import type { PurchaseOrderStatus } from '@prisma/client'
import { z } from 'zod'
import { PURCHASE_ORDER_STATUSES, listQuerySchema } from '../shared'
import type { Page, PurchaseOrderDto, SessionUser, purchaseOrderSchema } from '../shared'
import { ApiException } from '../common/api-exception'
import { audit } from '../common/audit'
import { pageOf, parseSort, skipTake } from '../common/list'
import { PrismaService } from '../prisma/prisma.service'
import { notFound } from '../catalog/errors'
import { StockService } from '../inventory/stock.service'
import { weightedAverageCost } from './weighted-cost'

export const purchaseOrderListQuerySchema = listQuerySchema.extend({
  status: z.enum(PURCHASE_ORDER_STATUSES).optional(),
  supplierId: z.string().max(100).optional(),
})
type PurchaseOrderListQuery = z.output<typeof purchaseOrderListQuerySchema>
type PurchaseOrderData = z.output<typeof purchaseOrderSchema>

const PO_SORTS = ['createdAt', 'number', 'total', 'status'] as const

const poInclude = {
  supplier: { select: { id: true, name: true } },
  items: {
    orderBy: { id: 'asc' },
    include: { variant: { select: { sku: true, name: true, product: { select: { name: true } } } } },
  },
} satisfies Prisma.PurchaseOrderInclude

type PoRow = Prisma.PurchaseOrderGetPayload<{ include: typeof poInclude }>

/** Unit costs and totals are shown to everyone with purchasing.manage (the contract's exception to costs.view). */
function toDto(po: PoRow): PurchaseOrderDto {
  return {
    id: po.id,
    number: po.number,
    status: po.status,
    supplier: po.supplier,
    notes: po.notes,
    total: po.total,
    itemCount: po.items.length,
    unitCount: po.items.reduce((sum, i) => sum + i.quantity, 0),
    orderedAt: po.orderedAt?.toISOString() ?? null,
    receivedAt: po.receivedAt?.toISOString() ?? null,
    createdAt: po.createdAt.toISOString(),
    items: po.items.map((i) => ({
      id: i.id,
      variantId: i.variantId,
      sku: i.variant.sku,
      productName: i.variant.product.name,
      variantName: i.variant.name,
      quantity: i.quantity,
      unitCost: i.unitCost,
    })),
  }
}

const badStatus = (from: PurchaseOrderStatus, action: string) =>
  new ApiException(409, 'BAD_STATUS', `A ${from.toLowerCase()} purchase order cannot be ${action}`)

@Injectable()
export class PurchaseOrdersService {
  constructor(
    private readonly db: PrismaService,
    private readonly stock: StockService,
  ) {}

  async list(query: PurchaseOrderListQuery): Promise<Page<PurchaseOrderDto>> {
    const where: Prisma.PurchaseOrderWhereInput = {}
    if (query.status) where.status = query.status
    if (query.supplierId) where.supplierId = query.supplierId
    if (query.q) {
      const contains = { contains: query.q, mode: 'insensitive' as const }
      where.OR = [{ number: contains }, { supplier: { name: contains } }, { items: { some: { variant: { sku: contains } } } }]
    }
    const sort = parseSort(query.sort, PO_SORTS, { field: 'createdAt', dir: 'desc' })
    const [total, rows] = await Promise.all([
      this.db.purchaseOrder.count({ where }),
      this.db.purchaseOrder.findMany({ where, orderBy: [{ [sort.field]: sort.dir }, { id: 'desc' }], ...skipTake(query), include: poInclude }),
    ])
    return pageOf(rows.map(toDto), total, query)
  }

  async get(id: string): Promise<PurchaseOrderDto> {
    const row = await this.db.purchaseOrder.findUnique({ where: { id }, include: poInclude })
    if (!row) throw notFound('Purchase order')
    return toDto(row)
  }

  private async checkRefs(input: PurchaseOrderData): Promise<void> {
    const [supplier, variants] = await Promise.all([
      this.db.supplier.findUnique({ where: { id: input.supplierId }, select: { id: true } }),
      this.db.variant.findMany({ where: { id: { in: input.items.map((i) => i.variantId) } }, select: { id: true } }),
    ])
    const found = new Set(variants.map((v) => v.id))
    const fields: Record<string, string> = {}
    if (!supplier) fields.supplierId = 'Supplier not found'
    input.items.forEach((item, i) => {
      if (!found.has(item.variantId)) fields[`items.${i}.variantId`] = 'Product variant not found'
    })
    if (Object.keys(fields).length > 0) throw new ApiException(400, 'VALIDATION', 'Please fix the highlighted fields', fields)
  }

  private static totalOf(input: PurchaseOrderData): number {
    return input.items.reduce((sum, i) => sum + i.quantity * i.unitCost, 0)
  }

  async create(input: PurchaseOrderData, actor: SessionUser): Promise<PurchaseOrderDto> {
    await this.checkRefs(input)
    const row = await this.db.$transaction(async (tx) => {
      const [{ n }] = await tx.$queryRaw<{ n: bigint }[]>`SELECT nextval('"PurchaseOrder_number_seq"') AS "n"`
      const number = `PO-${String(n).padStart(5, '0')}`
      const po = await tx.purchaseOrder.create({
        data: {
          number,
          supplierId: input.supplierId,
          notes: input.notes ?? null,
          total: PurchaseOrdersService.totalOf(input),
          items: { create: input.items.map((i) => ({ variantId: i.variantId, quantity: i.quantity, unitCost: i.unitCost })) },
        },
        include: poInclude,
      })
      await audit(tx, actor, 'purchase.create', 'PurchaseOrder', po.id, { number, supplierId: input.supplierId, total: po.total })
      return po
    })
    return toDto(row)
  }

  async update(id: string, input: PurchaseOrderData, actor: SessionUser): Promise<PurchaseOrderDto> {
    const current = await this.db.purchaseOrder.findUnique({ where: { id }, select: { status: true } })
    if (!current) throw notFound('Purchase order')
    if (current.status !== 'DRAFT') throw new ApiException(409, 'NOT_DRAFT', 'Only draft purchase orders can be edited')
    await this.checkRefs(input)
    const row = await this.db.$transaction(async (tx) => {
      // Guarded: a concurrent "order" or "cancel" wins and this edit fails cleanly
      const claimed = await tx.purchaseOrder.updateMany({
        where: { id, status: 'DRAFT' },
        data: { supplierId: input.supplierId, notes: input.notes ?? null, total: PurchaseOrdersService.totalOf(input) },
      })
      if (claimed.count === 0) throw new ApiException(409, 'NOT_DRAFT', 'Only draft purchase orders can be edited')
      await tx.purchaseOrderItem.deleteMany({ where: { purchaseId: id } })
      await tx.purchaseOrderItem.createMany({
        data: input.items.map((i) => ({ purchaseId: id, variantId: i.variantId, quantity: i.quantity, unitCost: i.unitCost })),
      })
      await audit(tx, actor, 'purchase.update', 'PurchaseOrder', id, {
        supplierId: input.supplierId,
        items: input.items.map((i) => ({ variantId: i.variantId, quantity: i.quantity, unitCost: i.unitCost })),
      })
      return tx.purchaseOrder.findUniqueOrThrow({ where: { id }, include: poInclude })
    })
    return toDto(row)
  }

  /** Moves the order from one of `from` to `to` with a guarded update, so two clicks never both succeed. */
  private async transition(
    tx: Prisma.TransactionClient,
    id: string,
    from: PurchaseOrderStatus[],
    data: Prisma.PurchaseOrderUpdateManyMutationInput & { status: PurchaseOrderStatus },
    action: string,
  ): Promise<void> {
    const moved = await tx.purchaseOrder.updateMany({ where: { id, status: { in: from } }, data })
    if (moved.count === 1) return
    const current = await tx.purchaseOrder.findUnique({ where: { id }, select: { status: true } })
    if (!current) throw notFound('Purchase order')
    throw badStatus(current.status, action)
  }

  async order(id: string, actor: SessionUser): Promise<PurchaseOrderDto> {
    const row = await this.db.$transaction(async (tx) => {
      await this.transition(tx, id, ['DRAFT'], { status: 'ORDERED', orderedAt: new Date() }, 'ordered')
      await audit(tx, actor, 'purchase.order', 'PurchaseOrder', id)
      return tx.purchaseOrder.findUniqueOrThrow({ where: { id }, include: poInclude })
    })
    return toDto(row)
  }

  /** ORDERED → RECEIVED: a PURCHASE movement per item, stock up, cost price = weighted average. */
  async receive(id: string, actor: SessionUser): Promise<PurchaseOrderDto> {
    const row = await this.db.$transaction(
      async (tx) => {
        await this.transition(tx, id, ['ORDERED'], { status: 'RECEIVED', receivedAt: new Date() }, 'received')
        const po = await tx.purchaseOrder.findUniqueOrThrow({ where: { id }, select: { number: true, items: true } })
        // Same lock order everywhere (by variant id) so two receipts never deadlock
        const items = [...po.items].sort((a, b) => a.variantId.localeCompare(b.variantId))
        const costs: { variantId: string; from: number; to: number }[] = []
        for (const item of items) {
          const [variant] = await tx.$queryRaw<{ stock: number; costPrice: number }[]>`
            SELECT "stock", "costPrice" FROM "Variant" WHERE "id" = ${item.variantId} FOR UPDATE`
          const costPrice = weightedAverageCost(variant.stock, variant.costPrice, item.quantity, item.unitCost)
          await this.stock.move(tx, {
            variantId: item.variantId,
            type: 'PURCHASE',
            quantity: item.quantity,
            unitCost: item.unitCost,
            note: `Received ${po.number}`,
            userId: actor.id,
            refs: { purchaseId: id },
          })
          await tx.variant.update({ where: { id: item.variantId }, data: { costPrice } })
          costs.push({ variantId: item.variantId, from: variant.costPrice, to: costPrice })
        }
        await audit(tx, actor, 'purchase.receive', 'PurchaseOrder', id, { number: po.number, costs })
        return tx.purchaseOrder.findUniqueOrThrow({ where: { id }, include: poInclude })
      },
      { timeout: 30_000 },
    )
    return toDto(row)
  }

  async cancel(id: string, actor: SessionUser): Promise<PurchaseOrderDto> {
    const row = await this.db.$transaction(async (tx) => {
      await this.transition(tx, id, ['DRAFT', 'ORDERED'], { status: 'CANCELLED' }, 'cancelled')
      await audit(tx, actor, 'purchase.cancel', 'PurchaseOrder', id)
      return tx.purchaseOrder.findUniqueOrThrow({ where: { id }, include: poInclude })
    })
    return toDto(row)
  }
}
