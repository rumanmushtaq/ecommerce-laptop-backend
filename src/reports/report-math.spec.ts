import { buildProfitMonths, dashboardRange, fillDays, profitRange } from './report-math'

describe('profitRange', () => {
  it('covers `count` months ending with `to`, as Karachi instants and calendar days', () => {
    const r = profitRange('2026-12', 12)
    expect(r.months).toHaveLength(12)
    expect(r.months[0]).toBe('2026-01')
    expect(r.months[11]).toBe('2026-12')
    expect(r.start.toISOString()).toBe('2025-12-31T19:00:00.000Z')
    expect(r.end.toISOString()).toBe('2026-12-31T19:00:00.000Z')
    expect(r.firstDay).toBe('2026-01-01')
    expect(r.endDay).toBe('2027-01-01')
  })

  it('crosses the year when the range does', () => {
    const r = profitRange('2027-02', 3)
    expect(r.months).toEqual(['2026-12', '2027-01', '2027-02'])
    expect(r.endDay).toBe('2027-03-01')
  })

  it('defaults to the current Karachi month (already the next month at 19:00 UTC on the last day)', () => {
    expect(profitRange(undefined, 1, new Date('2026-11-30T18:59:00Z')).months).toEqual(['2026-11'])
    expect(profitRange(undefined, 1, new Date('2026-11-30T19:00:00Z')).months).toEqual(['2026-12'])
  })

  it('handles a single month and the 24-month maximum', () => {
    expect(profitRange('2026-02', 1)).toMatchObject({ months: ['2026-02'], firstDay: '2026-02-01', endDay: '2026-03-01' })
    const long = profitRange('2026-12', 24)
    expect(long.months[0]).toBe('2025-01')
    expect(new Set(long.months).size).toBe(24)
  })
})

describe('buildProfitMonths', () => {
  const months = ['2026-10', '2026-11', '2026-12']

  it('zero-fills months with no activity', () => {
    const { months: rows, totals } = buildProfitMonths(months, { delivered: [], restocked: [], refunds: [], expenses: [] })
    expect(rows.map((m) => m.month)).toEqual(months)
    for (const m of rows) expect(m).toEqual({ month: m.month, revenue: 0, shippingIncome: 0, discounts: 0, costOfGoods: 0, refunds: 0, grossProfit: 0, expenses: 0, netProfit: 0, deliveredOrders: 0 })
    expect(totals.netProfit).toBe(0)
  })

  it('works out gross and net profit per month and in total', () => {
    const { months: rows, totals } = buildProfitMonths(months, {
      delivered: [
        { month: '2026-11', revenue: 1_000_00, shippingIncome: 50_00, discounts: 10_00, costOfGoods: 600_00, orders: 2 },
        { month: '2026-12', revenue: 500_00, shippingIncome: 0, discounts: 0, costOfGoods: 300_00, orders: 1 },
      ],
      restocked: [{ month: '2026-12', cost: 300_00 }],
      refunds: [{ month: '2026-12', amount: 500_00 }],
      expenses: [
        { month: '2026-10', amount: 70_00 },
        { month: '2026-12', amount: 20_00 },
      ],
    })
    expect(rows[0]).toMatchObject({ month: '2026-10', revenue: 0, grossProfit: 0, expenses: 70_00, netProfit: -70_00 })
    expect(rows[1]).toMatchObject({ revenue: 1_000_00, shippingIncome: 50_00, discounts: 10_00, costOfGoods: 600_00, grossProfit: 400_00, netProfit: 400_00, deliveredOrders: 2 })
    // Delivered and fully returned in the same month: revenue − refund − (cost − restocked cost) = 0
    expect(rows[2]).toMatchObject({ revenue: 500_00, refunds: 500_00, costOfGoods: 0, grossProfit: 0, expenses: 20_00, netProfit: -20_00 })
    expect(totals).toEqual({
      revenue: 1_500_00,
      shippingIncome: 50_00,
      discounts: 10_00,
      costOfGoods: 600_00,
      refunds: 500_00,
      grossProfit: 400_00,
      expenses: 90_00,
      netProfit: 310_00,
      deliveredOrders: 3,
    })
  })

  it('lets restocked cost go negative in a month with no deliveries (return of an older order)', () => {
    const { months: rows } = buildProfitMonths(['2026-12'], { delivered: [], restocked: [{ month: '2026-12', cost: 250_00 }], refunds: [{ month: '2026-12', amount: 400_00 }], expenses: [] })
    expect(rows[0]).toMatchObject({ costOfGoods: -250_00, refunds: 400_00, grossProfit: -150_00 })
  })

  it('ignores rows outside the requested months and adds up repeated months', () => {
    const { months: rows, totals } = buildProfitMonths(['2026-12'], {
      delivered: [
        { month: '2026-11', revenue: 999, shippingIncome: 0, discounts: 0, costOfGoods: 0, orders: 1 },
        { month: '2026-12', revenue: 100, shippingIncome: 0, discounts: 0, costOfGoods: 40, orders: 1 },
        { month: '2026-12', revenue: 200, shippingIncome: 0, discounts: 0, costOfGoods: 60, orders: 1 },
      ],
      restocked: [{ month: '2027-01', cost: 5 }],
      refunds: [],
      expenses: [{ month: '2026-01', amount: 7 }],
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ revenue: 300, costOfGoods: 100, grossProfit: 200, deliveredOrders: 2, expenses: 0 })
    expect(totals.revenue).toBe(300)
  })
})

describe('dashboardRange', () => {
  it('is the last N Karachi days including today, and the N days before', () => {
    const r = dashboardRange('2026-12-03', 7)
    expect(r.days).toEqual(['2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03'])
    expect(r.start.toISOString()).toBe('2026-11-26T19:00:00.000Z')
    expect(r.end.toISOString()).toBe('2026-12-03T19:00:00.000Z')
    expect(r.previousStart.toISOString()).toBe('2026-11-19T19:00:00.000Z')
    expect(r.todayStart.toISOString()).toBe('2026-12-02T19:00:00.000Z')
  })

  it('has 30 and 90 day variants', () => {
    expect(dashboardRange('2026-12-03', 30).days).toHaveLength(30)
    expect(dashboardRange('2026-12-03', 90).firstDay).toBe('2026-09-05')
  })
})

describe('fillDays', () => {
  it('zero-fills days without sales and keeps the order of the range', () => {
    expect(fillDays(['2026-12-01', '2026-12-02', '2026-12-03'], [{ day: '2026-12-02', revenue: 500, orders: 2 }])).toEqual([
      { date: '2026-12-01', revenue: 0, orders: 0 },
      { date: '2026-12-02', revenue: 500, orders: 2 },
      { date: '2026-12-03', revenue: 0, orders: 0 },
    ])
  })
})
