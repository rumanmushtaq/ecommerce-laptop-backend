import { Injectable } from '@nestjs/common'
import type { DiscountCode, Prisma } from '@prisma/client'
import type { z } from 'zod'
import { DISCOUNT_STATES } from '../shared'
import type { DiscountCodeDto, DiscountState, Page, SessionUser, discountCodeSchema, discountListQuerySchema } from '../shared'
import { inUse, notFound } from '../catalog/errors'
import { ApiException } from '../common/api-exception'
import { audit } from '../common/audit'
import { pageOf, parseSort, skipTake } from '../common/list'
import { isUniqueViolation } from '../common/prisma-errors'
import { PrismaService } from '../prisma/prisma.service'
import { discountState, discountStateWhere } from './discount-state'

type DiscountData = z.output<typeof discountCodeSchema>
type DiscountListQuery = z.output<typeof discountListQuerySchema>
export type DiscountPage = Page<DiscountCodeDto> & { counts: Record<DiscountState, number> }

const DISCOUNT_SORTS = ['code', 'createdAt', 'usedCount', 'endsAt'] as const

const codeTaken = () => new ApiException(409, 'CODE_TAKEN', 'That code is already in use', { code: 'Already in use' })
const codeLocked = () =>
  new ApiException(409, 'CODE_LOCKED', 'This code has been used, so its code and type can no longer change. Make a new code instead', {
    code: 'Used codes cannot be renamed or change type',
  })

interface Usage {
  totalDiscounted: number
  orderCount: number
}

function toDto(d: DiscountCode, usage: Usage | undefined, now: Date): DiscountCodeDto {
  return {
    id: d.id,
    code: d.code,
    type: d.type,
    value: d.value,
    minSubtotal: d.minSubtotal,
    maxUses: d.maxUses,
    usedCount: d.usedCount,
    startsAt: d.startsAt?.toISOString() ?? null,
    endsAt: d.endsAt?.toISOString() ?? null,
    active: d.active,
    state: discountState(d, now),
    totalDiscounted: usage?.totalDiscounted ?? 0,
    orderCount: usage?.orderCount ?? 0,
    createdAt: d.createdAt.toISOString(),
  }
}

function columns(input: DiscountData) {
  return {
    code: input.code,
    type: input.type,
    value: input.value,
    minSubtotal: input.minSubtotal,
    maxUses: input.maxUses,
    startsAt: input.startsAt ? new Date(input.startsAt) : null,
    endsAt: input.endsAt ? new Date(input.endsAt) : null,
    active: input.active,
  }
}

/** Discount codes (discounts.edit). The checkout applies them; this is the admin side. */
@Injectable()
export class DiscountsService {
  constructor(private readonly db: PrismaService) {}

  /** Discount given and orders placed per code, over orders that were not cancelled. */
  private async usage(ids: string[]): Promise<Map<string, Usage>> {
    if (ids.length === 0) return new Map()
    const rows = await this.db.order.groupBy({
      by: ['discountCodeId'],
      where: { discountCodeId: { in: ids }, status: { not: 'CANCELLED' } },
      _sum: { discountTotal: true },
      _count: { _all: true },
    })
    return new Map(rows.map((r) => [r.discountCodeId as string, { totalDiscounted: r._sum.discountTotal ?? 0, orderCount: r._count._all }]))
  }

  async list(query: DiscountListQuery): Promise<DiscountPage> {
    const now = new Date()
    const fields = this.db.discountCode.fields
    const search: Prisma.DiscountCodeWhereInput[] = query.q ? [{ code: { contains: query.q.trim(), mode: 'insensitive' } }] : []
    const where: Prisma.DiscountCodeWhereInput = { AND: [...search, ...(query.state ? [discountStateWhere(query.state, fields, now)] : [])] }
    const sort = parseSort(query.sort, DISCOUNT_SORTS, { field: 'createdAt', dir: 'desc' })
    const orderBy: Prisma.DiscountCodeOrderByWithRelationInput[] =
      sort.field === 'endsAt' ? [{ endsAt: { sort: sort.dir, nulls: 'last' } }, { id: sort.dir }] : [{ [sort.field]: sort.dir }, { id: sort.dir }]
    const [total, rows, ...stateCounts] = await Promise.all([
      this.db.discountCode.count({ where }),
      this.db.discountCode.findMany({ where, orderBy, ...skipTake(query) }),
      ...DISCOUNT_STATES.map((s) => this.db.discountCode.count({ where: { AND: [...search, discountStateWhere(s, fields, now)] } })),
    ])
    const usage = await this.usage(rows.map((r) => r.id))
    const counts = Object.fromEntries(DISCOUNT_STATES.map((s, i) => [s, stateCounts[i]])) as Record<DiscountState, number>
    return { ...pageOf(rows.map((r) => toDto(r, usage.get(r.id), now)), total, query), counts }
  }

  async get(id: string): Promise<DiscountCodeDto> {
    const row = await this.db.discountCode.findUnique({ where: { id } })
    if (!row) throw notFound('Discount code')
    return toDto(row, (await this.usage([id])).get(id), new Date())
  }

  async create(input: DiscountData, actor: SessionUser): Promise<DiscountCodeDto> {
    try {
      const row = await this.db.$transaction(async (tx) => {
        const created = await tx.discountCode.create({ data: columns(input) })
        await audit(tx, actor, 'discount.create', 'DiscountCode', created.id, { ...input })
        return created
      })
      return toDto(row, undefined, new Date())
    } catch (e) {
      throw isUniqueViolation(e, 'code') ? codeTaken() : e
    }
  }

  /** Full replace. A code that was used keeps its code and type (orders and receipts show them). */
  async update(id: string, input: DiscountData, actor: SessionUser): Promise<DiscountCodeDto> {
    try {
      await this.db.$transaction(async (tx) => {
        // Row lock: a checkout using the code at this moment either finishes first (and we see usedCount > 0) or waits
        const [current] = await tx.$queryRaw<{ code: string; type: string; usedCount: number }[]>`
          SELECT "code", "type"::text AS "type", "usedCount" FROM "DiscountCode" WHERE "id" = ${id} FOR UPDATE`
        if (!current) throw notFound('Discount code')
        if (current.usedCount > 0 && (current.code !== input.code || current.type !== input.type)) throw codeLocked()
        await tx.discountCode.update({ where: { id }, data: columns(input) })
        await audit(tx, actor, 'discount.update', 'DiscountCode', id, { ...input, previousCode: current.code })
      })
    } catch (e) {
      throw isUniqueViolation(e, 'code') ? codeTaken() : e
    }
    return this.get(id)
  }

  /** Only codes no order ever used (cancelled orders too); otherwise deactivate it. */
  async remove(id: string, actor: SessionUser): Promise<void> {
    const current = await this.db.discountCode.findUnique({ where: { id }, select: { code: true, usedCount: true, _count: { select: { orders: true } } } })
    if (!current) throw notFound('Discount code')
    if (current._count.orders > 0 || current.usedCount > 0) throw inUse('Orders used this code. Deactivate it instead')
    await this.db.$transaction(async (tx) => {
      // Guarded: an order placed with it since the check above keeps the code
      const removed = await tx.$executeRaw`
        DELETE FROM "DiscountCode" WHERE "id" = ${id} AND "usedCount" = 0 AND NOT EXISTS (SELECT 1 FROM "Order" WHERE "discountCodeId" = ${id})`
      if (removed !== 1) throw inUse('Orders used this code. Deactivate it instead')
      await audit(tx, actor, 'discount.delete', 'DiscountCode', id, { code: current.code })
    })
  }
}
