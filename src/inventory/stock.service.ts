import { Injectable } from '@nestjs/common'
import type { Prisma, StockMovementType } from '@prisma/client'
import { ApiException } from '../common/api-exception'

export interface StockMove {
  variantId: string
  type: StockMovementType
  /** Signed: +20 received, -1 sold */
  quantity: number
  /** Paisa per unit for PURCHASE / RETURN movements */
  unitCost?: number | null
  note?: string | null
  /** Admin who caused it (null for shopper checkouts and system jobs) */
  userId?: string | null
  /** What caused it, for the movement history */
  refs?: { orderId?: string; purchaseId?: string; returnId?: string }
}

export interface StockMoveResult {
  movementId: string
  /** Stock right after this movement */
  stock: number
}

/**
 * The only place stock changes. Always call inside a transaction (orders, returns and purchase
 * receipts pass their own `tx`), so the ledger row and the cached Variant.stock commit together.
 */
@Injectable()
export class StockService {
  async move(tx: Prisma.TransactionClient, m: StockMove): Promise<StockMoveResult> {
    if (!Number.isInteger(m.quantity) || m.quantity === 0) throw new Error(`StockService.move: bad quantity ${m.quantity}`)
    // Guarded update: the row lock serialises concurrent moves and the WHERE re-checks the fresh stock,
    // so parallel sales or adjustments can never take stock below zero.
    const rows = await tx.$queryRaw<{ stock: number }[]>`
      UPDATE "Variant" SET "stock" = "stock" + ${m.quantity}, "updatedAt" = NOW()
      WHERE "id" = ${m.variantId} AND "stock" + ${m.quantity} >= 0
      RETURNING "stock"`
    if (rows.length === 0) {
      const variant = await tx.variant.findUnique({ where: { id: m.variantId }, select: { stock: true, sku: true } })
      if (!variant) throw new ApiException(404, 'NOT_FOUND', 'Product variant not found')
      const message = `Only ${variant.stock} in stock for ${variant.sku}`
      throw new ApiException(409, 'NEGATIVE_STOCK', message, { quantity: message })
    }
    const movement = await tx.stockMovement.create({
      data: {
        variantId: m.variantId,
        type: m.type,
        quantity: m.quantity,
        unitCost: m.unitCost ?? null,
        note: m.note ?? null,
        userId: m.userId ?? null,
        orderId: m.refs?.orderId ?? null,
        purchaseId: m.refs?.purchaseId ?? null,
        returnId: m.refs?.returnId ?? null,
      },
      select: { id: true },
    })
    return { movementId: movement.id, stock: rows[0].stock }
  }
}
