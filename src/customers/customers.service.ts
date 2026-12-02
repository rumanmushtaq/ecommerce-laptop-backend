import { Injectable } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import type { z } from 'zod'
import type { CustomerDetail, CustomerListItem, Page, customerListQuerySchema } from '../shared'
import { notFound } from '../catalog/errors'
import { escapeLike, pageOf, parseSort, skipTake } from '../common/list'
import { phoneDigits } from '../orders/order-common'
import { OrdersService } from '../orders/orders.service'
import { PrismaService } from '../prisma/prisma.service'

type CustomerListQuery = z.output<typeof customerListQuerySchema>

const CUSTOMER_SORTS = ['totalSpent', 'orderCount', 'lastOrderAt', 'name', 'createdAt'] as const
const SORT_SQL: Record<(typeof CUSTOMER_SORTS)[number], Prisma.Sql> = {
  totalSpent: Prisma.sql`"totalSpent"`,
  orderCount: Prisma.sql`"orderCount"`,
  lastOrderAt: Prisma.sql`"lastOrderAt"`,
  name: Prisma.sql`lower(c."name")`,
  createdAt: Prisma.sql`c."createdAt"`,
}

interface CustomerRow {
  id: string
  name: string
  phone: string
  email: string | null
  hasAccount: boolean
  emailVerifiedAt: Date | null
  createdAt: Date
  orderCount: number
  activeCount: number
  totalSpent: bigint | number
  lastOrderAt: Date | null
}

/**
 * Per-customer order stats in one pass. totalSpent = totals of orders that are not CANCELLED, minus refunds.
 * orderCount counts every order placed (cancelled too); averageOrder uses the non-cancelled ones.
 */
const STATS = Prisma.sql`
  WITH s AS (
    SELECT "customerId", COUNT(*)::int AS "orderCount", COUNT(*) FILTER (WHERE "status" <> 'CANCELLED')::int AS "activeCount",
           COALESCE(SUM("total") FILTER (WHERE "status" <> 'CANCELLED'), 0)::bigint AS "spent", MAX("createdAt") AS "lastOrderAt"
    FROM "Order" GROUP BY "customerId"
  ), r AS (
    SELECT o."customerId", SUM(rr."refundAmount")::bigint AS "refunded"
    FROM "ReturnRequest" rr JOIN "Order" o ON o."id" = rr."orderId"
    WHERE rr."status" = 'REFUNDED' GROUP BY o."customerId"
  )
  SELECT c."id", c."name", c."phone", c."email", (c."passwordHash" IS NOT NULL) AS "hasAccount", c."emailVerifiedAt", c."createdAt",
         COALESCE(s."orderCount", 0) AS "orderCount", COALESCE(s."activeCount", 0) AS "activeCount",
         (COALESCE(s."spent", 0) - COALESCE(r."refunded", 0))::bigint AS "totalSpent", s."lastOrderAt"
  FROM "Customer" c LEFT JOIN s ON s."customerId" = c."id" LEFT JOIN r ON r."customerId" = c."id"`

function toListItem(r: CustomerRow): CustomerListItem {
  return {
    id: r.id,
    name: r.name,
    phone: r.phone,
    email: r.email,
    hasAccount: r.hasAccount,
    orderCount: Number(r.orderCount),
    totalSpent: Number(r.totalSpent),
    lastOrderAt: r.lastOrderAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
  }
}

/** Admin customers (customers.view). Shoppers and guests alike; stats come from their orders. */
@Injectable()
export class CustomersService {
  constructor(
    private readonly db: PrismaService,
    private readonly orders: OrdersService,
  ) {}

  async list(query: CustomerListQuery): Promise<Page<CustomerListItem>> {
    const conds: Prisma.Sql[] = []
    if (query.q) {
      const pattern = `%${escapeLike(query.q)}%`
      const digits = phoneDigits(query.q)
      conds.push(
        Prisma.sql`(c."name" ILIKE ${pattern} OR c."email" ILIKE ${pattern} OR c."phone" ILIKE ${pattern}${
          digits ? Prisma.sql` OR c."phone" LIKE ${`%${digits}%`}` : Prisma.empty
        })`,
      )
    }
    if (query.hasAccount !== undefined) conds.push(query.hasAccount ? Prisma.sql`c."passwordHash" IS NOT NULL` : Prisma.sql`c."passwordHash" IS NULL`)
    const where = conds.length ? Prisma.sql`WHERE ${Prisma.join(conds, ' AND ')}` : Prisma.empty
    const sort = parseSort(query.sort, CUSTOMER_SORTS, { field: 'createdAt', dir: 'desc' })
    const dir = sort.dir === 'asc' ? Prisma.sql`ASC` : Prisma.sql`DESC`
    const { skip, take } = skipTake(query)
    const [rows, [{ count }]] = await Promise.all([
      this.db.$queryRaw<CustomerRow[]>`${STATS} ${where} ORDER BY ${SORT_SQL[sort.field]} ${dir} NULLS LAST, c."id" ${dir} LIMIT ${take} OFFSET ${skip}`,
      this.db.$queryRaw<{ count: bigint }[]>`SELECT COUNT(*) AS "count" FROM "Customer" c ${where}`,
    ])
    return pageOf(rows.map(toListItem), Number(count), query)
  }

  async detail(id: string): Promise<CustomerDetail> {
    const [row] = await this.db.$queryRaw<CustomerRow[]>`${STATS} WHERE c."id" = ${id}`
    if (!row) throw notFound('Customer')
    const [addresses, orders] = await Promise.all([
      this.db.$queryRaw<{ address: string; city: string; province: string; postalCode: string | null; lastUsedAt: Date }[]>`
        SELECT "shipAddress" AS "address", "shipCity" AS "city", "shipProvince" AS "province", "shipPostalCode" AS "postalCode",
               MAX("createdAt") AS "lastUsedAt"
        FROM "Order" WHERE "customerId" = ${id}
        GROUP BY "shipAddress", "shipCity", "shipProvince", "shipPostalCode"
        ORDER BY "lastUsedAt" DESC LIMIT 20`,
      this.orders.forCustomer(id),
    ])
    const item = toListItem(row)
    const active = Number(row.activeCount)
    return {
      ...item,
      emailVerified: row.emailVerifiedAt !== null,
      averageOrder: active > 0 ? Math.round(item.totalSpent / active) : 0,
      addresses: addresses.map((a) => ({ ...a, lastUsedAt: a.lastUsedAt.toISOString() })),
      orders,
    }
  }
}
