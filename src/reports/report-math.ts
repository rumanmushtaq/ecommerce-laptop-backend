import type { DashboardStats, ProfitMonth, ProfitReport } from '../shared'
import { addMonths, daysEnding, karachiDayStart, karachiMonth, karachiMonthStart, monthsEnding } from '../common/karachi'

// ---------- Dashboard ----------

export interface DashboardRange {
  /** Karachi days in the range, oldest first (the last one is today) */
  days: string[]
  firstDay: string
  today: string
  /** Instants: range start, range end (exclusive), previous range start, start of today */
  start: Date
  end: Date
  previousStart: Date
  todayStart: Date
}

/** The last `count` Karachi days including today, and the same number of days before them. */
export function dashboardRange(today: string, count: number): DashboardRange {
  const days = daysEnding(today, count)
  return {
    days,
    firstDay: days[0],
    today,
    start: karachiDayStart(days[0]),
    end: karachiDayStart(today, 1),
    previousStart: karachiDayStart(days[0], -count),
    todayStart: karachiDayStart(today),
  }
}

/** One row per day, oldest first; days without orders are zero. */
export function fillDays(days: string[], rows: { day: string; revenue: number; orders: number }[]): DashboardStats['salesByDay'] {
  const byDay = new Map(rows.map((r) => [r.day, r]))
  return days.map((date) => ({ date, revenue: byDay.get(date)?.revenue ?? 0, orders: byDay.get(date)?.orders ?? 0 }))
}

// ---------- Profit & loss ----------

export interface ProfitRange {
  /** "YYYY-MM", oldest first */
  months: string[]
  /** Instants: first month's start, the month after the last one's start (exclusive) */
  start: Date
  end: Date
  /** Calendar days for `@db.Date` columns: first day and the day after the last month (exclusive) */
  firstDay: string
  endDay: string
}

/** `count` months ending with `to` (default: the current Karachi month). */
export function profitRange(to: string | undefined, count: number, now = new Date()): ProfitRange {
  const last = to ?? karachiMonth(now)
  const months = monthsEnding(last, count)
  const after = addMonths(last, 1)
  return {
    months,
    start: karachiMonthStart(months[0]),
    end: karachiMonthStart(after),
    firstDay: `${months[0]}-01`,
    endDay: `${after}-01`,
  }
}

export interface ProfitSource {
  /** Orders delivered in the month: totals, shipping, discounts, unitCost × quantity and how many */
  delivered: { month: string; revenue: number; shippingIncome: number; discounts: number; costOfGoods: number; orders: number }[]
  /** Cost of returned items put back on the shelf in the month (return received) */
  restocked: { month: string; cost: number }[]
  /** Return refunds resolved in the month */
  refunds: { month: string; amount: number }[]
  /** Expenses dated in the month */
  expenses: { month: string; amount: number }[]
}

type MonthTotals = Omit<ProfitMonth, 'month'>

const zero = (): MonthTotals => ({
  revenue: 0,
  shippingIncome: 0,
  discounts: 0,
  costOfGoods: 0,
  refunds: 0,
  grossProfit: 0,
  expenses: 0,
  netProfit: 0,
  deliveredOrders: 0,
})

/** Grouped SQL rows → one zero-filled ProfitMonth per month (oldest first) plus totals. Rows outside `months` are ignored. */
export function buildProfitMonths(months: string[], src: ProfitSource): Pick<ProfitReport, 'months' | 'totals'> {
  const byMonth = new Map(months.map((m) => [m, zero()]))
  for (const d of src.delivered) {
    const m = byMonth.get(d.month)
    if (!m) continue
    m.revenue += d.revenue
    m.shippingIncome += d.shippingIncome
    m.discounts += d.discounts
    m.costOfGoods += d.costOfGoods
    m.deliveredOrders += d.orders
  }
  for (const r of src.restocked) {
    const m = byMonth.get(r.month)
    if (m) m.costOfGoods -= r.cost
  }
  for (const r of src.refunds) {
    const m = byMonth.get(r.month)
    if (m) m.refunds += r.amount
  }
  for (const e of src.expenses) {
    const m = byMonth.get(e.month)
    if (m) m.expenses += e.amount
  }
  const totals = zero()
  const list: ProfitMonth[] = months.map((month) => {
    const m = byMonth.get(month)!
    m.grossProfit = m.revenue - m.refunds - m.costOfGoods
    m.netProfit = m.grossProfit - m.expenses
    for (const k of Object.keys(totals) as (keyof MonthTotals)[]) totals[k] += m[k]
    return { month, ...m }
  })
  return { months: list, totals }
}
