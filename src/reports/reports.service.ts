import { Injectable } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { can } from '../shared'
import type { DashboardStats, ProfitReport, SessionUser } from '../shared'
import { rupees, toCsv } from '../common/csv'
import { dateColumn, karachiDate } from '../common/karachi'
import { PrismaService } from '../prisma/prisma.service'
import { buildProfitMonths, dashboardRange, fillDays, profitRange } from './report-math'

/**
 * A JS Date as a UTC `timestamp` for raw SQL. Prisma binds Dates as timestamptz; the columns are `timestamp`
 * (UTC wall time), so the comparison must not depend on the session's TimeZone setting.
 */
const ts = (d: Date) => Prisma.sql`(${d}::timestamptz AT TIME ZONE 'UTC')`
/** A UTC `timestamp` column as its Karachi wall time (UTC+5, no DST). */
const pk = (column: Prisma.Sql) => Prisma.sql`(${column} + interval '5 hours')`

const num = (v: bigint | number | null | undefined) => Number(v ?? 0)

export const PROFIT_CSV_HEADER = [
  'Month',
  'Revenue (Rs)',
  'Shipping income (Rs)',
  'Discounts (Rs)',
  'Cost of goods (Rs)',
  'Refunds (Rs)',
  'Gross profit (Rs)',
  'Expenses (Rs)',
  'Net profit (Rs)',
  'Delivered orders',
]

/** Dashboard and profit & loss: a few grouped SQL queries each, never one query per row. */
@Injectable()
export class ReportsService {
  constructor(private readonly db: PrismaService) {}

  async dashboard(days: number, actor: SessionUser, now = new Date()): Promise<DashboardStats> {
    const r = dashboardRange(karachiDate(now), days)
    const inRange = Prisma.sql`o."status" <> 'CANCELLED' AND o."createdAt" >= ${ts(r.start)} AND o."createdAt" < ${ts(r.end)}`
    const showProfit = can(actor.role, 'costs.view')
    const showExpenses = can(actor.role, 'expenses.view')

    const [[summary], byDay, top, lowStock, recent, margin, expenses] = await Promise.all([
      this.db.$queryRaw<
        {
          revenue: bigint
          orderCount: number
          discounts: bigint
          previousRevenue: bigint
          previousOrderCount: number
          revenueToday: bigint
          ordersToday: number
          toShip: number
          openReturns: number
        }[]
      >`
        SELECT
          COALESCE(SUM(o."total") FILTER (WHERE o."createdAt" >= ${ts(r.start)}), 0)::bigint AS "revenue",
          COUNT(*) FILTER (WHERE o."createdAt" >= ${ts(r.start)})::int AS "orderCount",
          COALESCE(SUM(o."discountTotal") FILTER (WHERE o."createdAt" >= ${ts(r.start)}), 0)::bigint AS "discounts",
          COALESCE(SUM(o."total") FILTER (WHERE o."createdAt" < ${ts(r.start)}), 0)::bigint AS "previousRevenue",
          COUNT(*) FILTER (WHERE o."createdAt" < ${ts(r.start)})::int AS "previousOrderCount",
          COALESCE(SUM(o."total") FILTER (WHERE o."createdAt" >= ${ts(r.todayStart)}), 0)::bigint AS "revenueToday",
          COUNT(*) FILTER (WHERE o."createdAt" >= ${ts(r.todayStart)})::int AS "ordersToday",
          (SELECT COUNT(*) FROM "Order" WHERE "status" IN ('PENDING', 'CONFIRMED', 'PACKED'))::int AS "toShip",
          (SELECT COUNT(*) FROM "ReturnRequest" WHERE "status" IN ('REQUESTED', 'APPROVED', 'RECEIVED'))::int AS "openReturns"
        FROM "Order" o
        WHERE o."status" <> 'CANCELLED' AND o."createdAt" >= ${ts(r.previousStart)} AND o."createdAt" < ${ts(r.end)}`,
      this.db.$queryRaw<{ day: string; revenue: bigint; orders: number }[]>`
        SELECT to_char(${pk(Prisma.sql`o."createdAt"`)}, 'YYYY-MM-DD') AS "day", SUM(o."total")::bigint AS "revenue", COUNT(*)::int AS "orders"
        FROM "Order" o WHERE ${inRange} GROUP BY 1`,
      this.db.$queryRaw<{ productId: string; name: string; image: string | null; units: bigint; revenue: bigint }[]>`
        SELECT p."id" AS "productId", p."name", SUM(oi."quantity")::bigint AS "units", SUM(oi."lineTotal")::bigint AS "revenue",
               (SELECT pi."url" FROM "ProductImage" pi WHERE pi."productId" = p."id" ORDER BY pi."sortOrder", pi."id" LIMIT 1) AS "image"
        FROM "OrderItem" oi
        JOIN "Order" o ON o."id" = oi."orderId"
        JOIN "Variant" v ON v."id" = oi."variantId"
        JOIN "Product" p ON p."id" = v."productId"
        WHERE ${inRange}
        GROUP BY p."id"
        ORDER BY "units" DESC, "revenue" DESC, p."name" ASC
        LIMIT 5`,
      this.db.variant.findMany({
        where: { active: true, stock: { lte: this.db.variant.fields.lowStockAt }, product: { status: { not: 'ARCHIVED' } } },
        orderBy: [{ stock: 'asc' }, { sku: 'asc' }],
        take: 10,
        select: { id: true, productId: true, name: true, sku: true, stock: true, lowStockAt: true, product: { select: { name: true } } },
      }),
      this.db.order.findMany({
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 6,
        select: { id: true, number: true, total: true, status: true, createdAt: true, customer: { select: { name: true } } },
      }),
      showProfit
        ? this.db.$queryRaw<{ margin: bigint }[]>`
            SELECT COALESCE(SUM((oi."unitPrice" - oi."unitCost")::bigint * oi."quantity"), 0)::bigint AS "margin"
            FROM "OrderItem" oi JOIN "Order" o ON o."id" = oi."orderId" WHERE ${inRange}`
        : Promise.resolve(null),
      showExpenses
        ? this.db.expense.aggregate({ where: { date: { gte: dateColumn(r.firstDay), lte: dateColumn(r.today) } }, _sum: { amount: true } })
        : Promise.resolve(null),
    ])

    const revenue = num(summary.revenue)
    const orderCount = summary.orderCount
    const stats: DashboardStats = {
      rangeDays: days,
      revenue,
      previousRevenue: num(summary.previousRevenue),
      orderCount,
      previousOrderCount: summary.previousOrderCount,
      averageOrderValue: orderCount > 0 ? Math.round(revenue / orderCount) : 0,
      ordersToday: summary.ordersToday,
      revenueToday: num(summary.revenueToday),
      toShip: summary.toShip,
      openReturns: summary.openReturns,
      salesByDay: fillDays(
        r.days,
        byDay.map((d) => ({ day: d.day, revenue: num(d.revenue), orders: d.orders })),
      ),
      topProducts: top.map((t) => ({ productId: t.productId, name: t.name, image: t.image, units: num(t.units), revenue: num(t.revenue) })),
      lowStock: lowStock.map((v) => ({
        variantId: v.id,
        productId: v.productId,
        productName: v.product.name,
        variantName: v.name,
        sku: v.sku,
        stock: v.stock,
        lowStockAt: v.lowStockAt,
      })),
      recentOrders: recent.map((o) => ({
        id: o.id,
        number: o.number,
        customerName: o.customer.name,
        total: o.total,
        status: o.status,
        createdAt: o.createdAt.toISOString(),
      })),
    }
    if (margin) stats.grossProfit = num(margin[0]?.margin) - num(summary.discounts)
    if (expenses) stats.expenses = expenses._sum.amount ?? 0
    return stats
  }

  async profit(query: { to?: string; months: number }, now = new Date()): Promise<ProfitReport> {
    const r = profitRange(query.to, query.months, now)
    const month = (column: Prisma.Sql) => Prisma.sql`to_char(${pk(column)}, 'YYYY-MM')`
    const expenseDays = Prisma.sql`e."date" >= ${r.firstDay}::date AND e."date" < ${r.endDay}::date`

    const [delivered, restocked, refunds, expenses, byCategory] = await Promise.all([
      // An order counts once, in the month it was delivered (deliveredAt is set with its DELIVERED event and
      // kept when it later becomes RETURNED)
      this.db.$queryRaw<{ month: string; revenue: bigint; shippingIncome: bigint; discounts: bigint; costOfGoods: bigint; orders: number }[]>`
        WITH d AS (
          SELECT o."id", o."total", o."shippingFee", o."discountTotal", ${month(Prisma.sql`o."deliveredAt"`)} AS "month"
          FROM "Order" o
          WHERE o."status" IN ('DELIVERED', 'RETURNED') AND o."deliveredAt" >= ${ts(r.start)} AND o."deliveredAt" < ${ts(r.end)}
        ), c AS (
          SELECT oi."orderId", SUM(oi."unitCost"::bigint * oi."quantity") AS "cost"
          FROM "OrderItem" oi JOIN d ON d."id" = oi."orderId" GROUP BY oi."orderId"
        )
        SELECT d."month", SUM(d."total")::bigint AS "revenue", SUM(d."shippingFee")::bigint AS "shippingIncome",
               SUM(d."discountTotal")::bigint AS "discounts", COALESCE(SUM(c."cost"), 0)::bigint AS "costOfGoods", COUNT(*)::int AS "orders"
        FROM d LEFT JOIN c ON c."orderId" = d."id"
        GROUP BY d."month"`,
      // Returned items put back on the shelf: their RETURN stock movement is written when the return is received
      this.db.$queryRaw<{ month: string; cost: bigint }[]>`
        SELECT ${month(Prisma.sql`m."createdAt"`)} AS "month", COALESCE(SUM(m."quantity"::bigint * COALESCE(m."unitCost", 0)), 0)::bigint AS "cost"
        FROM "StockMovement" m
        WHERE m."type" = 'RETURN' AND m."createdAt" >= ${ts(r.start)} AND m."createdAt" < ${ts(r.end)}
        GROUP BY 1`,
      this.db.$queryRaw<{ month: string; amount: bigint }[]>`
        SELECT ${month(Prisma.sql`rr."resolvedAt"`)} AS "month", SUM(rr."refundAmount")::bigint AS "amount"
        FROM "ReturnRequest" rr
        WHERE rr."status" = 'REFUNDED' AND rr."resolvedAt" >= ${ts(r.start)} AND rr."resolvedAt" < ${ts(r.end)}
        GROUP BY 1`,
      this.db.$queryRaw<{ month: string; amount: bigint }[]>`
        SELECT to_char(e."date", 'YYYY-MM') AS "month", SUM(e."amount")::bigint AS "amount"
        FROM "Expense" e WHERE ${expenseDays} GROUP BY 1`,
      this.db.$queryRaw<{ categoryId: string; name: string; color: string; amount: bigint }[]>`
        SELECT c."id" AS "categoryId", c."name", c."color", SUM(e."amount")::bigint AS "amount"
        FROM "Expense" e JOIN "ExpenseCategory" c ON c."id" = e."categoryId"
        WHERE ${expenseDays}
        GROUP BY c."id"
        ORDER BY "amount" DESC, c."name" ASC`,
    ])

    const { months, totals } = buildProfitMonths(r.months, {
      delivered: delivered.map((d) => ({
        month: d.month,
        revenue: num(d.revenue),
        shippingIncome: num(d.shippingIncome),
        discounts: num(d.discounts),
        costOfGoods: num(d.costOfGoods),
        orders: d.orders,
      })),
      restocked: restocked.map((x) => ({ month: x.month, cost: num(x.cost) })),
      refunds: refunds.map((x) => ({ month: x.month, amount: num(x.amount) })),
      expenses: expenses.map((x) => ({ month: x.month, amount: num(x.amount) })),
    })
    return {
      months,
      totals,
      expensesByCategory: byCategory.map((c) => ({ categoryId: c.categoryId, name: c.name, color: c.color, amount: num(c.amount) })),
    }
  }

  profitCsv(report: ProfitReport): string {
    const row = (label: string, m: ProfitReport['totals']) => [
      label,
      rupees(m.revenue),
      rupees(m.shippingIncome),
      rupees(m.discounts),
      rupees(m.costOfGoods),
      rupees(m.refunds),
      rupees(m.grossProfit),
      rupees(m.expenses),
      rupees(m.netProfit),
      m.deliveredOrders,
    ]
    return toCsv(PROFIT_CSV_HEADER, [...report.months.map((m) => row(m.month, m)), row('Total', report.totals)])
  }
}
