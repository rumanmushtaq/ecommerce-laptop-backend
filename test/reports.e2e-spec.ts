import type { INestApplication } from '@nestjs/common'
import request from 'supertest'
import type { DashboardStats, OrderStatus, ProfitReport, ReturnStatus } from '../src/shared'
import { addDays, addMonths, daysInMonth, karachiDate, karachiDayStart, karachiMonth, karachiMonthStart } from '../src/common/karachi'
import type { PrismaService } from '../src/prisma/prisma.service'
import { CSRF, startApp } from './helpers'
import { TO_DELIVERED, advance, buildOrdersFixture, deliveredOrder, makePromo, orderIdOf, placeOrder } from './orders-fixture'
import type { StoreFixture } from './store-fixture'
import { makeCategory, makeExpense } from './money-fixture'

const IMG = (name: string) => `https://res.cloudinary.com/demo/image/upload/v1/products/${name}.png`

describe('Reports', () => {
  let app: INestApplication
  let db: PrismaService
  let f: StoreFixture
  let customerId: string
  let seq = 0
  const http = () => request(app.getHttpServer())

  beforeAll(async () => {
    ;({ app, db } = await startApp())
  })
  beforeEach(async () => {
    f = await buildOrdersFixture(app, db)
    await db.$executeRawUnsafe('TRUNCATE TABLE "Expense", "RecurringExpense", "ExpenseCategory" RESTART IDENTITY CASCADE')
    customerId = (await db.customer.create({ data: { name: 'Ayesha Malik', phone: '+923331112223' } })).id
  })
  afterAll(async () => {
    await app.close()
  })

  /** An order straight in the database, at an exact moment, with exact prices and costs. */
  async function insertOrder(o: {
    createdAt: Date
    status: OrderStatus
    lines: { sku: string; quantity: number; unitPrice: number; unitCost: number }[]
    discountTotal?: number
    shippingFee?: number
    deliveredAt?: Date | null
  }) {
    const subtotal = o.lines.reduce((s, l) => s + l.unitPrice * l.quantity, 0)
    const total = subtotal - (o.discountTotal ?? 0) + (o.shippingFee ?? 0)
    seq++
    return db.order.create({
      data: {
        number: `NX-T${seq}`,
        customerId,
        status: o.status,
        subtotal,
        discountTotal: o.discountTotal ?? 0,
        shippingFee: o.shippingFee ?? 0,
        total,
        shipName: 'Ayesha Malik',
        shipPhone: '+923331112223',
        shipAddress: 'House 1, Street 2, Gulberg III',
        shipCity: 'Lahore',
        shipProvince: 'Punjab',
        createdAt: o.createdAt,
        deliveredAt: o.deliveredAt ?? null,
        items: {
          create: o.lines.map((l) => ({
            variantId: f.variants[l.sku],
            productName: l.sku,
            variantName: l.sku,
            sku: l.sku,
            unitPrice: l.unitPrice,
            unitCost: l.unitCost,
            quantity: l.quantity,
            lineTotal: l.unitPrice * l.quantity,
          })),
        },
      },
      include: { items: true },
    })
  }
  const insertReturn = (orderId: string, status: ReturnStatus, extra: { refundAmount?: number; resolvedAt?: Date } = {}) =>
    db.returnRequest.create({ data: { orderId, status, reason: 'Does not fit my desk', ...extra } })

  // ---------- Dashboard ----------

  describe('GET /reports/dashboard', () => {
    async function dashboardFixture() {
      const today = karachiDate()
      const todayStart = karachiDayStart(today)
      const firstDay = addDays(today, -6)
      const start = karachiDayStart(firstDay)
      const previousStart = karachiDayStart(firstDay, -7)
      const scar = { sku: 'SCAR-32', quantity: 1, unitPrice: 600_000_00, unitCost: 500_000_00 }
      const u27 = (quantity: number) => ({ sku: 'U27-1', quantity, unitPrice: 150_000_00, unitCost: 120_000_00 })
      const lat = { sku: 'LAT-1', quantity: 1, unitPrice: 350_000_00, unitCost: 280_000_00 }

      const o1 = await insertOrder({ createdAt: todayStart, status: 'PENDING', lines: [scar] }) // first moment of today
      const o2 = await insertOrder({ createdAt: new Date(todayStart.getTime() - 1), status: 'CONFIRMED', lines: [u27(2)], discountTotal: 10_000_00 }) // last ms of yesterday
      const o3 = await insertOrder({ createdAt: start, status: 'DELIVERED', lines: [lat], shippingFee: 500_00, deliveredAt: start }) // first ms of the range
      const o4 = await insertOrder({ createdAt: new Date(start.getTime() - 1), status: 'DELIVERED', lines: [u27(1)] }) // previous window
      const o5 = await insertOrder({ createdAt: previousStart, status: 'PACKED', lines: [u27(1)] }) // first ms of previous window
      const o6 = await insertOrder({ createdAt: new Date(previousStart.getTime() - 1), status: 'DELIVERED', lines: [u27(1)] }) // outside both
      const o7 = await insertOrder({ createdAt: new Date(todayStart.getTime() + 1000), status: 'CANCELLED', lines: [{ sku: 'SCAR-64', quantity: 5, unitPrice: 750_000_00, unitCost: 600_000_00 }] })
      await insertReturn(o3.id, 'REQUESTED')
      await insertReturn(o4.id, 'REJECTED')
      await insertReturn(o6.id, 'RECEIVED')

      const cat = (await makeCategory(db, 'Rent')).id
      await makeExpense(db, { categoryId: cat, amount: 1_000_00, date: today })
      await makeExpense(db, { categoryId: cat, amount: 2_000_00, date: firstDay })
      await makeExpense(db, { categoryId: cat, amount: 4_000_00, date: addDays(firstDay, -1) })
      await makeExpense(db, { categoryId: cat, amount: 8_000_00, date: addDays(today, 1) })

      // Stock: everything plenty, then a few low ones (ties by SKU)
      await db.variant.updateMany({ data: { stock: 100, lowStockAt: 3 } })
      await db.variant.update({ where: { sku: 'TUF-1' }, data: { stock: 0 } })
      await db.variant.update({ where: { sku: 'SCAR-64' }, data: { stock: 1 } })
      await db.variant.update({ where: { sku: 'ZEPH-16' }, data: { stock: 3 } }) // equal to lowStockAt counts
      await db.variant.update({ where: { sku: 'LAT-1' }, data: { stock: 9, lowStockAt: 10 } })
      await db.variant.update({ where: { sku: 'ZEPH-OLD' }, data: { stock: 0 } }) // inactive variant: left out
      await db.variant.updateMany({ where: { productId: f.ids['archived-laptop'] }, data: { stock: 0 } }) // archived product: left out
      await db.variant.updateMany({ where: { productId: f.ids['draft-laptop'] }, data: { stock: 2 } }) // draft: still stock to watch
      const draftSku = (await db.variant.findFirstOrThrow({ where: { productId: f.ids['draft-laptop'] } })).sku
      return { today, firstDay, o1, o2, o3, o4, o5, o7, draftSku }
    }

    it('answers the known fixture: totals, previous window, today, to-ship, returns, days, top products, low stock, recent', async () => {
      const x = await dashboardFixture()
      const res = await f.team.owner.get('/reports/dashboard').query({ days: 7 })
      expect(res.status).toBe(200)
      expect(res.headers['cache-control']).toBe('no-store')
      const d = res.body as DashboardStats
      expect(d).toMatchObject({
        rangeDays: 7,
        revenue: 600_000_00 + 290_000_00 + 350_500_00,
        orderCount: 3,
        averageOrderValue: 413_500_00,
        previousRevenue: 300_000_00,
        previousOrderCount: 2,
        ordersToday: 1,
        revenueToday: 600_000_00,
        toShip: 3,
        openReturns: 2,
        // (100k + 2×30k + 70k) margin − 10k discount
        grossProfit: 220_000_00,
        expenses: 3_000_00,
      })
      expect(d.salesByDay).toHaveLength(7)
      expect(d.salesByDay[0]).toEqual({ date: x.firstDay, revenue: 350_500_00, orders: 1 })
      expect(d.salesByDay[5]).toEqual({ date: addDays(x.today, -1), revenue: 290_000_00, orders: 1 })
      expect(d.salesByDay[6]).toEqual({ date: x.today, revenue: 600_000_00, orders: 1 })
      expect(d.salesByDay.slice(1, 5).every((s) => s.revenue === 0 && s.orders === 0)).toBe(true)

      expect(d.topProducts).toEqual([
        { productId: f.ids['ultrasharp-u27'], name: 'UltraSharp U27', image: IMG('default'), units: 2, revenue: 300_000_00 },
        { productId: f.ids['strix-scar-16'], name: 'Strix Scar 16', image: IMG('scar-front'), units: 1, revenue: 600_000_00 },
        { productId: f.ids['latitude-7450'], name: 'Latitude 7450', image: IMG('default'), units: 1, revenue: 350_000_00 },
      ])
      expect(d.lowStock.map((l) => [l.sku, l.stock, l.lowStockAt])).toEqual([
        ['TUF-1', 0, 3],
        ['SCAR-64', 1, 3],
        [x.draftSku, 2, 3],
        ['ZEPH-16', 3, 3],
        ['LAT-1', 9, 10],
      ])
      expect(d.lowStock[1]).toEqual({ variantId: f.variants['SCAR-64'], productId: f.ids['strix-scar-16'], productName: 'Strix Scar 16', variantName: 'Scar 64GB', sku: 'SCAR-64', stock: 1, lowStockAt: 3 })
      expect(d.recentOrders.map((o) => o.number)).toEqual([x.o7, x.o1, x.o2, x.o3, x.o4, x.o5].map((o) => o.number))
      expect(d.recentOrders[0]).toEqual({ id: x.o7.id, number: x.o7.number, customerName: 'Ayesha Malik', total: 3_750_000_00, status: 'CANCELLED', createdAt: x.o7.createdAt.toISOString() })
    })

    it('widens to 30 and 90 days and defaults to 30', async () => {
      await dashboardFixture()
      const d30 = (await f.team.owner.get('/reports/dashboard').query({ days: 30 })).body as DashboardStats
      expect(d30).toMatchObject({ rangeDays: 30, orderCount: 6, previousOrderCount: 0 })
      expect(d30.salesByDay).toHaveLength(30)
      expect(d30.salesByDay.reduce((s, x) => s + x.revenue, 0)).toBe(d30.revenue)
      const def = (await f.team.owner.get('/reports/dashboard')).body as DashboardStats
      expect(def.rangeDays).toBe(30)
      expect(((await f.team.owner.get('/reports/dashboard').query({ days: 90 })).body as DashboardStats).salesByDay).toHaveLength(90)
    })

    it('answers zeros (and empty lists) on an empty shop', async () => {
      await db.variant.updateMany({ data: { stock: 100 } })
      const d = (await f.team.owner.get('/reports/dashboard').query({ days: 7 })).body as DashboardStats
      expect(d).toMatchObject({ revenue: 0, orderCount: 0, averageOrderValue: 0, previousRevenue: 0, ordersToday: 0, toShip: 0, openReturns: 0, grossProfit: 0, expenses: 0 })
      expect(d.topProducts).toEqual([])
      expect(d.lowStock).toEqual([])
      expect(d.recentOrders).toEqual([])
      expect(d.salesByDay.every((s) => s.revenue === 0)).toBe(true)
    })

    it('shows grossProfit only with costs.view and expenses only with expenses.view', async () => {
      await dashboardFixture()
      for (const role of ['owner', 'accountant'] as const) {
        const d = (await f.team[role].get('/reports/dashboard').query({ days: 7 })).body as DashboardStats
        expect(d.grossProfit).toBe(220_000_00)
        expect(d.expenses).toBe(3_000_00)
      }
      const m = await f.team.manager.get('/reports/dashboard').query({ days: 7 })
      expect(m.status).toBe(200)
      expect(m.body).not.toHaveProperty('grossProfit')
      expect(m.body).not.toHaveProperty('expenses')
      expect(m.body.revenue).toBe(1_240_500_00)
      expect((await f.team.staff.get('/reports/dashboard')).status).toBe(403)
      expect((await http().get('/reports/dashboard')).status).toBe(401)
    })

    it('accepts only 7, 30 or 90 days', async () => {
      for (const days of ['14', '0', 'abc', '-7']) {
        const res = await f.team.owner.get('/reports/dashboard').query({ days })
        expect(res.status).toBe(400)
        expect(res.body.fields).toHaveProperty('days')
      }
    })
  })

  // ---------- Profit & loss ----------

  describe('GET /reports/profit', () => {
    it('counts a delivered, a discounted+shipped and a returned+refunded order in this month (through the real API)', async () => {
      const owner = f.team.owner
      // A: delivered and paid, free delivery
      await deliveredOrder(app, owner, db, [{ variantId: f.variants['U27-1'], quantity: 1 }])
      // E: promo takes it under the free-delivery threshold → Rs 500 delivery
      await makePromo(db, { code: 'SIXTY', type: 'FIXED', value: 60_000_00 })
      const e = await placeOrder(app, [{ variantId: f.variants['U27-1'], quantity: 1 }], { promoCode: 'SIXTY' })
      expect(e.quote).toMatchObject({ discount: 60_000_00, shippingFee: 500_00, total: 90_500_00 })
      await advance(owner, await orderIdOf(db, e.number), ...TO_DELIVERED)
      // B: delivered, paid, returned (restocked) and refunded in full → RETURNED
      const b = await deliveredOrder(app, owner, db, [{ variantId: f.variants['LAT-1'], quantity: 1 }])
      const asked = await http()
        .post('/returns')
        .set(CSRF)
        .send({ number: b.number, phone: '+923001234567', reason: 'Fan noise under light load', items: [{ orderItemId: b.detail.items[0].id, quantity: 1 }] })
      expect(asked.status).toBe(201)
      const rid = asked.body.id as string
      expect((await owner.post(`/returns/${rid}/approve`).set(CSRF).send({})).status).toBe(200)
      const ret = await db.returnRequest.findUniqueOrThrow({ where: { id: rid }, include: { items: true } })
      expect((await owner.post(`/returns/${rid}/receive`).set(CSRF).send({ items: [{ returnItemId: ret.items[0].id, restock: true }] })).status).toBe(200)
      expect((await owner.post(`/returns/${rid}/refund`).set(CSRF).send({ amount: 350_000_00 })).status).toBe(200)
      expect((await db.order.findUniqueOrThrow({ where: { id: b.id } })).status).toBe('RETURNED')
      // C cancelled, D still pending: not in the P&L
      const c = await placeOrder(app, [{ variantId: f.variants['U27-1'], quantity: 1 }])
      await advance(owner, await orderIdOf(db, c.number), 'CANCELLED')
      await placeOrder(app, [{ variantId: f.variants['U27-1'], quantity: 1 }])

      const res = await f.team.accountant.get('/reports/profit').query({ months: 1 })
      expect(res.status).toBe(200)
      const report = res.body as ProfitReport
      expect(report.months).toEqual([
        {
          month: karachiMonth(),
          revenue: 150_000_00 + 90_500_00 + 350_000_00,
          shippingIncome: 500_00,
          discounts: 60_000_00,
          // 120k + 120k + 280k sold, 280k put back on the shelf
          costOfGoods: 240_000_00,
          refunds: 350_000_00,
          grossProfit: 500_00,
          expenses: 0,
          netProfit: 500_00,
          deliveredOrders: 3,
        },
      ])
      expect(report.totals).toEqual({ ...report.months[0], month: undefined })
      expect(report.expensesByCategory).toEqual([])
    })

    async function monthsFixture() {
      const m0 = karachiMonth()
      const m1 = addMonths(m0, -1)
      const m2 = addMonths(m0, -2)
      const m1Start = karachiMonthStart(m1)
      // X: delivered at the first instant of m1 (created in m2: counts by delivery, not creation)
      await insertOrder({ createdAt: karachiMonthStart(m2), status: 'DELIVERED', deliveredAt: m1Start, lines: [{ sku: 'U27-1', quantity: 1, unitPrice: 200_000_00, unitCost: 150_000_00 }] })
      // Y: delivered at the last ms of m2, returned and refunded in m1
      const y = await insertOrder({
        createdAt: karachiMonthStart(m2),
        status: 'RETURNED',
        deliveredAt: new Date(m1Start.getTime() - 1),
        lines: [{ sku: 'LAT-1', quantity: 1, unitPrice: 100_000_00, unitCost: 70_000_00 }],
      })
      const yReturn = await insertReturn(y.id, 'REFUNDED', { refundAmount: 100_000_00, resolvedAt: new Date(m1Start.getTime() + 86_400_000) })
      await db.stockMovement.create({
        data: { variantId: f.variants['LAT-1'], type: 'RETURN', quantity: 1, unitCost: 70_000_00, orderId: y.id, returnId: yReturn.id, createdAt: new Date(m1Start.getTime() + 3_600_000) },
      })
      // Not delivered: cancelled and pending orders in m1
      await insertOrder({ createdAt: m1Start, status: 'CANCELLED', lines: [{ sku: 'U27-1', quantity: 1, unitPrice: 1, unitCost: 1 }] })
      await insertOrder({ createdAt: m1Start, status: 'PENDING', lines: [{ sku: 'U27-1', quantity: 1, unitPrice: 1, unitCost: 1 }] })
      // A cancel-restock movement is not a customer return
      await db.stockMovement.create({ data: { variantId: f.variants['U27-1'], type: 'CANCEL_RESTOCK', quantity: 1, unitCost: 1_000_00, createdAt: m1Start } })

      const rent = (await makeCategory(db, 'Rent')).id
      const ads = (await makeCategory(db, 'Marketing', '#f59e0b')).id
      await makeExpense(db, { categoryId: rent, amount: 10_000_00, date: `${m1}-01` })
      await makeExpense(db, { categoryId: ads, amount: 5_000_00, date: `${m2}-${daysInMonth(m2)}` })
      await makeExpense(db, { categoryId: ads, amount: 3_000_00, date: `${m0}-01` })
      await makeExpense(db, { categoryId: rent, amount: 9_000_00, date: addDays(`${m2}-01`, -1) })
      return { m0, m1, m2, rent, ads }
    }

    it('buckets by Karachi month: delivery month, refund month, restock month, expense date', async () => {
      const x = await monthsFixture()
      const res = await f.team.owner.get('/reports/profit').query({ to: x.m1, months: 2 })
      expect(res.status).toBe(200)
      const r = res.body as ProfitReport
      expect(r.months).toEqual([
        { month: x.m2, revenue: 100_000_00, shippingIncome: 0, discounts: 0, costOfGoods: 70_000_00, refunds: 0, grossProfit: 30_000_00, expenses: 5_000_00, netProfit: 25_000_00, deliveredOrders: 1 },
        { month: x.m1, revenue: 200_000_00, shippingIncome: 0, discounts: 0, costOfGoods: 80_000_00, refunds: 100_000_00, grossProfit: 20_000_00, expenses: 10_000_00, netProfit: 10_000_00, deliveredOrders: 1 },
      ])
      expect(r.totals).toEqual({ revenue: 300_000_00, shippingIncome: 0, discounts: 0, costOfGoods: 150_000_00, refunds: 100_000_00, grossProfit: 50_000_00, expenses: 15_000_00, netProfit: 35_000_00, deliveredOrders: 2 })
      expect(r.expensesByCategory).toEqual([
        { categoryId: x.rent, name: 'Rent', color: '#ff7a1a', amount: 10_000_00 },
        { categoryId: x.ads, name: 'Marketing', color: '#f59e0b', amount: 5_000_00 },
      ])
    })

    it('defaults to 12 months ending this month, zero-filled, oldest first', async () => {
      const x = await monthsFixture()
      const r = (await f.team.owner.get('/reports/profit')).body as ProfitReport
      expect(r.months).toHaveLength(12)
      expect(r.months[11].month).toBe(x.m0)
      expect(r.months[0].month).toBe(addMonths(x.m0, -11))
      expect(r.months[11]).toMatchObject({ revenue: 0, expenses: 3_000_00, netProfit: -3_000_00 })
      expect(r.months[0]).toMatchObject({ revenue: 0, costOfGoods: 0, expenses: 0, deliveredOrders: 0 })
      expect(r.totals.expenses).toBe(18_000_00 + 9_000_00)
    })

    it('exports one CSV row per month plus a Total row', async () => {
      const x = await monthsFixture()
      const res = await f.team.accountant.get('/reports/profit.csv').query({ to: x.m1, months: 2 })
      expect(res.status).toBe(200)
      expect(res.headers['content-type']).toBe('text/csv; charset=utf-8')
      expect(res.headers['content-disposition']).toBe(`attachment; filename="profit-${x.m2}-to-${x.m1}.csv"`)
      expect(res.text.split('\r\n')).toEqual([
        '﻿Month,Revenue (Rs),Shipping income (Rs),Discounts (Rs),Cost of goods (Rs),Refunds (Rs),Gross profit (Rs),Expenses (Rs),Net profit (Rs),Delivered orders',
        `${x.m2},100000,0,0,70000,0,30000,5000,25000,1`,
        `${x.m1},200000,0,0,80000,100000,20000,10000,10000,1`,
        'Total,300000,0,0,150000,100000,50000,15000,35000,2',
        '',
      ])
    })

    it('writes negative months as plain negative numbers in the CSV', async () => {
      const m0 = karachiMonth()
      const cat = (await makeCategory(db, 'Rent')).id
      await makeExpense(db, { categoryId: cat, amount: 1_234_56, date: `${m0}-01` })
      const res = await f.team.owner.get('/reports/profit.csv').query({ months: 1 })
      expect(res.text.split('\r\n')[1]).toBe(`${m0},0,0,0,0,0,0,1234.56,-1234.56,0`)
    })

    it('validates the query (400)', async () => {
      for (const query of [{ months: 0 }, { months: 25 }, { months: 'x' }, { to: '2026-13' }, { to: '2026-1' }, { to: 'december' }]) {
        expect((await f.team.owner.get('/reports/profit').query(query)).status).toBe(400)
        expect((await f.team.owner.get('/reports/profit.csv').query(query)).status).toBe(400)
      }
    })

    it('is for reports.profit (OWNER, ACCOUNTANT): MANAGER and STAFF get 403, signed-out 401', async () => {
      for (const role of ['manager', 'staff'] as const) {
        expect((await f.team[role].get('/reports/profit')).status).toBe(403)
        expect((await f.team[role].get('/reports/profit.csv')).status).toBe(403)
      }
      expect((await http().get('/reports/profit')).status).toBe(401)
      expect((await http().get('/reports/profit.csv')).status).toBe(401)
    })
  })
})
