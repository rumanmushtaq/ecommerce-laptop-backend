import type { INestApplication } from '@nestjs/common'
import request from 'supertest'
import type { CustomerDetail, CustomerListItem } from '../src/shared'
import type { PrismaService } from '../src/prisma/prisma.service'
import { CSRF, registerShopper, startApp } from './helpers'
import { advance, buildOrdersFixture, deliveredOrder, orderIdOf, placeOrder } from './orders-fixture'
import { allKeys } from './store-fixture'
import type { StoreFixture } from './store-fixture'

describe('Admin customers', () => {
  let app: INestApplication
  let db: PrismaService
  let f: StoreFixture
  const v = (sku: string) => f.variants[sku]
  const owner = () => f.team.owner

  beforeAll(async () => {
    ;({ app, db } = await startApp())
  })
  beforeEach(async () => {
    f = await buildOrdersFixture(app, db)
  })
  afterAll(async () => {
    await app.close()
  })

  /**
   * Hina (account): delivered 2 × U27 (300k, paid, 50k refunded on a one-unit return), a cancelled LAT (350k) and a pending PA (300k).
   * Bilal (guest): one pending AW (900k). Zara (account, no orders).
   */
  async function seed() {
    const { agent: hina, customer: hinaRow } = await registerShopper(app)
    const delivered = await deliveredOrder(app, owner(), db, [{ variantId: v('U27-1'), quantity: 2 }])
    const item = (await db.orderItem.findFirstOrThrow({ where: { orderId: delivered.id } })).id
    const rid = (await request(app.getHttpServer()).post('/returns').set(CSRF).send({ number: delivered.number, phone: '0300 1234567', reason: 'Stand is wobbly, please check', items: [{ orderItemId: item, quantity: 1 }] })).body.id
    await owner().post(`/returns/${rid}/approve`).set(CSRF).send({})
    const ri = (await owner().get(`/returns/${rid}`)).body.items[0].id
    await owner().post(`/returns/${rid}/receive`).set(CSRF).send({ items: [{ returnItemId: ri, restock: true }] })
    await owner().post(`/returns/${rid}/refund`).set(CSRF).send({ amount: 50_000_00 })

    const cancelled = await placeOrder(hina, [{ variantId: v('LAT-1'), quantity: 1 }], { address: { address: 'Flat 3, Gulberg III Main Boulevard', city: 'Lahore' } })
    await advance(owner(), await orderIdOf(db, cancelled.number), 'CANCELLED')
    const pending = await placeOrder(hina, [{ variantId: v('PA-1'), quantity: 1 }], { address: { address: 'Office 9, Blue Area Jinnah Avenue', city: 'Islamabad', province: 'Islamabad Capital Territory', postalCode: '44000' } })

    const bilal = await placeOrder(app, [{ variantId: v('AW-1'), quantity: 1 }], { address: { name: 'Bilal Ahmed', phone: '0333 7778888', email: 'bilal@mail.com' } })
    const { customer: zara } = await registerShopper(app, { name: 'Zara Malik', email: 'zara@mail.com', phone: '0345 1112223' })
    // dates: Hina's last order newest
    await db.order.update({ where: { number: bilal.number }, data: { createdAt: new Date(Date.now() - 3_600_000) } })
    return { hinaRow, zara, bilalNumber: bilal.number, pendingNumber: pending.number, deliveredNumber: delivered.number, cancelledNumber: cancelled.number }
  }

  it('lists customers with order count, totalSpent (no cancelled, minus refunds) and last order', async () => {
    const s = await seed()
    const res = await f.team.staff.get('/customers?sort=totalSpent:desc')
    expect(res.status).toBe(200)
    expect(res.body.total).toBe(3)
    const rows = res.body.items as CustomerListItem[]
    expect(rows.map((c) => c.name)).toEqual(['Bilal Ahmed', 'Hina Shopper', 'Zara Malik'])
    expect(rows[1]).toEqual<CustomerListItem>({
      id: s.hinaRow.id,
      name: 'Hina Shopper',
      phone: '+923001234567',
      email: 'hina@mail.com',
      hasAccount: true,
      orderCount: 3,
      totalSpent: 300_000_00 - 50_000_00 + 300_000_00,
      lastOrderAt: expect.any(String),
      createdAt: expect.any(String),
    })
    expect(rows[0]).toMatchObject({ hasAccount: false, orderCount: 1, totalSpent: 900_000_00, email: 'bilal@mail.com' })
    expect(rows[2]).toMatchObject({ orderCount: 0, totalSpent: 0, lastOrderAt: null })
    expect(allKeys(res.body).has('passwordHash')).toBe(false)
  })

  it('sorts by every allowed field and filters by account and search', async () => {
    await seed()
    const names = async (qs: string) => ((await owner().get(`/customers?${qs}`)).body.items as CustomerListItem[]).map((c) => c.name)
    expect(await names('sort=orderCount:desc')).toEqual(['Hina Shopper', 'Bilal Ahmed', 'Zara Malik'])
    expect(await names('sort=lastOrderAt:desc')).toEqual(['Hina Shopper', 'Bilal Ahmed', 'Zara Malik'])
    expect(await names('sort=name:asc')).toEqual(['Bilal Ahmed', 'Hina Shopper', 'Zara Malik'])
    expect(await names('sort=createdAt:asc')).toEqual(['Hina Shopper', 'Bilal Ahmed', 'Zara Malik'])
    expect(await names('hasAccount=true&sort=name:asc')).toEqual(['Hina Shopper', 'Zara Malik'])
    expect(await names('hasAccount=false')).toEqual(['Bilal Ahmed'])
    expect(await names('q=ZARA')).toEqual(['Zara Malik'])
    expect(await names('q=bilal%40mail')).toEqual(['Bilal Ahmed'])
    expect(await names('q=0333-7778888')).toEqual(['Bilal Ahmed'])
    expect(await names('q=%25')).toEqual([])
    const p2 = (await owner().get('/customers?pageSize=2&page=2&sort=name:asc')).body
    expect(p2).toMatchObject({ total: 3, page: 2, pageSize: 2 })
    expect(p2.items.map((c: CustomerListItem) => c.name)).toEqual(['Zara Malik'])
  })

  it('shows one customer with distinct addresses (newest first), orders and average order', async () => {
    const s = await seed()
    const res = await f.team.accountant.get(`/customers/${s.hinaRow.id}`)
    expect(res.status).toBe(200)
    const c = res.body as CustomerDetail
    expect(c).toMatchObject({ name: 'Hina Shopper', emailVerified: false, orderCount: 3, totalSpent: 550_000_00, averageOrder: 275_000_00 })
    expect(c.addresses.map((a) => a.city)).toEqual(['Islamabad', 'Lahore', 'Lahore'])
    expect(c.addresses[0]).toEqual({ address: 'Office 9, Blue Area Jinnah Avenue', city: 'Islamabad', province: 'Islamabad Capital Territory', postalCode: '44000', lastUsedAt: expect.any(String) })
    expect(c.orders.map((o) => o.number)).toEqual([s.pendingNumber, s.cancelledNumber, s.deliveredNumber])
    expect(c.orders.map((o) => o.status)).toEqual(['PENDING', 'CANCELLED', 'DELIVERED'])
    expect(allKeys(c).has('unitCost')).toBe(false)
    expect((await owner().get('/customers/nope')).status).toBe(404)
  })

  it('needs an admin session; a shopper cookie is not enough', async () => {
    const { agent } = await registerShopper(app)
    expect((await request(app.getHttpServer()).get('/customers')).status).toBe(401)
    expect((await agent.get('/customers')).status).toBe(401)
    expect((await f.team.manager.get('/customers')).status).toBe(200)
  })

  it('keeps a delivered order in totalSpent until it is refunded', async () => {
    const o = await deliveredOrder(app, owner(), db, [{ variantId: v('LAT-1'), quantity: 1 }])
    const id = (await db.order.findUniqueOrThrow({ where: { id: o.id } })).customerId
    expect((await owner().get(`/customers/${id}`)).body.totalSpent).toBe(350_000_00)
  })
})
