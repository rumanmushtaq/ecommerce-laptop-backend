import type { INestApplication } from '@nestjs/common'
import request from 'supertest'
import { ORDER_STATUSES, ORDER_TRANSITIONS } from '../src/shared'
import type { OrderDetail, OrderListItem, OrderStatus } from '../src/shared'
import type { PrismaService } from '../src/prisma/prisma.service'
import { CSRF, outbox, startApp } from './helpers'
import { TO_DELIVERED, advance, buildOrdersFixture, makePromo, moveReq, orderIdOf, placeOrder, stockOf } from './orders-fixture'
import { allKeys } from './store-fixture'
import type { StoreFixture } from './store-fixture'

describe('Admin orders', () => {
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
    outbox(app).length = 0
  })
  afterAll(async () => {
    await app.close()
  })

  async function newOrder(lines = [{ variantId: v('U27-1'), quantity: 2 }], opts: Parameters<typeof placeOrder>[2] = {}) {
    const placed = await placeOrder(app, lines, opts)
    return { ...placed, id: await orderIdOf(db, placed.number) }
  }

  describe('detail and permissions', () => {
    it('shows the full order with profit and unit cost to the owner and accountant', async () => {
      const { id, number } = await newOrder()
      for (const agent of [f.team.owner, f.team.accountant]) {
        const res = await agent.get(`/orders/${id}`)
        expect(res.status).toBe(200)
        const d = res.body as OrderDetail
        expect(d).toMatchObject({
          number,
          status: 'PENDING',
          paymentStatus: 'UNPAID',
          allowedNext: ['CONFIRMED', 'CANCELLED'],
          customer: { name: 'Hina Khan', phone: '+923001234567', email: 'hina.k@mail.com', orderCount: 1, hasAccount: false },
          shipping: { name: 'Hina Khan', phone: '+923001234567', email: 'hina.k@mail.com', address: 'House 12, Street 4, DHA Phase 5', city: 'Lahore', province: 'Punjab', postalCode: null },
          subtotal: 300_000_00,
          discount: 0,
          discountCode: null,
          shippingFee: 0,
          total: 300_000_00,
          profit: 300_000_00 - 2 * 120_000_00,
          courier: null,
          trackingNumber: null,
          returns: [],
        })
        expect(d.items).toEqual([expect.objectContaining({ sku: 'U27-1', unitPrice: 150_000_00, unitCost: 120_000_00, quantity: 2, lineTotal: 300_000_00, returnedQuantity: 0 })])
        expect(d.events).toEqual([{ id: expect.any(String), status: 'PENDING', note: 'Order placed', visibleToCustomer: true, by: null, at: expect.any(String) }])
      }
    })

    it('hides profit and unit cost from staff and managers (no costs.view)', async () => {
      const { id } = await newOrder()
      for (const agent of [f.team.staff, f.team.manager]) {
        const res = await agent.get(`/orders/${id}`)
        expect(res.status).toBe(200)
        const keys = allKeys(res.body)
        expect(keys.has('profit')).toBe(false)
        expect(keys.has('unitCost')).toBe(false)
        expect(keys.has('costPrice')).toBe(false)
      }
    })

    it('lets staff edit orders, but the accountant only reads (403 on every write)', async () => {
      const { id } = await newOrder()
      expect((await moveReq(f.team.staff, id, 'CONFIRMED')).status).toBe(200)
      expect((await moveReq(f.team.accountant, id, 'PACKED')).status).toBe(403)
      expect((await f.team.accountant.post(`/orders/${id}/notes`).set(CSRF).send({ note: 'hi' })).status).toBe(403)
      expect((await f.team.accountant.post(`/orders/${id}/payment`).set(CSRF).send({ status: 'PAID' })).status).toBe(403)
      expect((await f.team.accountant.get('/orders')).status).toBe(200)
      expect((await db.order.findUniqueOrThrow({ where: { id } })).status).toBe('CONFIRMED')
    })

    it('needs an admin session (shopper cookies do not count) and the CSRF header', async () => {
      const { id } = await newOrder()
      expect((await request(app.getHttpServer()).get('/orders')).status).toBe(401)
      expect((await request(app.getHttpServer()).get(`/orders/${id}`)).status).toBe(401)
      const noCsrf = await owner().post(`/orders/${id}/status`).send({ status: 'CONFIRMED' })
      expect(noCsrf.status).toBe(403)
      expect(noCsrf.body.code).toBe('CSRF')
      expect((await db.order.findUniqueOrThrow({ where: { id } })).status).toBe('PENDING')
    })

    it('answers 404 for an unknown order', async () => {
      expect((await owner().get('/orders/nope')).status).toBe(404)
      expect((await moveReq(owner(), 'nope', 'CONFIRMED')).status).toBe(404)
      expect((await owner().post('/orders/nope/payment').set(CSRF).send({ status: 'PAID' })).status).toBe(404)
      expect((await owner().post('/orders/nope/notes').set(CSRF).send({ note: 'x' })).status).toBe(404)
    })
  })

  describe('status changes', () => {
    it('walks the happy path with events (by whom), audit rows and an email at each shopper-facing step', async () => {
      const { id, number } = await newOrder()
      await advance(owner(), id, 'CONFIRMED', 'PACKED')
      const shipped = await moveReq(owner(), id, 'SHIPPED', { courier: 'Leopards', trackingNumber: 'LP-55102', note: 'Fragile, handle with care' })
      expect(shipped.status).toBe(200)
      expect(shipped.body).toMatchObject({ status: 'SHIPPED', courier: 'Leopards', trackingNumber: 'LP-55102', allowedNext: ['OUT_FOR_DELIVERY', 'DELIVERED'] })
      await advance(owner(), id, 'OUT_FOR_DELIVERY', 'DELIVERED')
      const d = (await owner().get(`/orders/${id}`)).body as OrderDetail
      expect(d.status).toBe('DELIVERED')
      expect(d.events.map((e) => e.status)).toEqual(['PENDING', 'CONFIRMED', 'PACKED', 'SHIPPED', 'OUT_FOR_DELIVERY', 'DELIVERED'])
      expect(d.events.slice(1).every((e) => e.by?.id === f.team.ids.owner && e.by.name === 'Owner User')).toBe(true)
      expect(d.events[3].note).toBe('Fragile, handle with care')
      expect((await db.order.findUniqueOrThrow({ where: { id } })).deliveredAt).toBeInstanceOf(Date)

      const audits = await db.auditLog.findMany({ where: { entity: 'Order', entityId: id }, orderBy: { createdAt: 'asc' } })
      expect(audits.map((a) => (a.data as { to: string }).to)).toEqual(['CONFIRMED', 'PACKED', 'SHIPPED', 'OUT_FOR_DELIVERY', 'DELIVERED'])
      expect(audits.every((a) => a.userId === f.team.ids.owner && a.action === 'order.status')).toBe(true)

      const subjects = outbox(app).filter((m) => m.to === 'hina.k@mail.com').map((m) => m.subject)
      expect(subjects).toEqual([
        `Order ${number} placed — thank you!`,
        `Order ${number} confirmed`,
        `Order ${number} has shipped`,
        `Order ${number} is out for delivery`,
        `Order ${number} delivered`,
      ])
      const shipMail = outbox(app).find((m) => m.subject.includes('has shipped'))!
      for (const part of ['Leopards', 'LP-55102', `/track?number=${number}&phone=%2B923001234567`]) {
        expect(shipMail.text).toContain(part)
        expect(shipMail.html).toContain(part.replace(/&/g, '&amp;'))
      }
    })

    it('needs courier and tracking number to ship (400 VALIDATION)', async () => {
      const { id } = await newOrder()
      await advance(owner(), id, 'CONFIRMED', 'PACKED')
      const res = await owner().post(`/orders/${id}/status`).set(CSRF).send({ status: 'SHIPPED', courier: 'TCS' })
      expect(res.status).toBe(400)
      expect(res.body.code).toBe('VALIDATION')
      expect(res.body.fields.trackingNumber).toBeDefined()
      expect((await db.order.findUniqueOrThrow({ where: { id } })).status).toBe('PACKED')
    })

    it('refuses every move that is not in ORDER_TRANSITIONS with 409 BAD_TRANSITION', async () => {
      // One order parked at each reachable status (CANCELLED from PENDING; RETURNED set in the database)
      const parked: Partial<Record<OrderStatus, string>> = {}
      const path: OrderStatus[] = ['PENDING', 'CONFIRMED', 'PACKED', 'SHIPPED', 'OUT_FOR_DELIVERY', 'DELIVERED']
      for (let i = 0; i < path.length; i++) {
        const { id } = await newOrder([{ variantId: v('LAT-1'), quantity: 1 }])
        if (i > 0) await advance(owner(), id, ...path.slice(1, i + 1))
        parked[path[i]] = id
      }
      parked.CANCELLED = (await newOrder([{ variantId: v('LAT-1'), quantity: 1 }])).id
      await advance(owner(), parked.CANCELLED, 'CANCELLED')
      parked.RETURNED = (await newOrder([{ variantId: v('LAT-1'), quantity: 1 }])).id
      await db.order.update({ where: { id: parked.RETURNED }, data: { status: 'RETURNED' } })

      let refused = 0
      for (const from of ORDER_STATUSES) {
        for (const to of ORDER_STATUSES) {
          if (ORDER_TRANSITIONS[from].includes(to)) continue
          const res = await moveReq(owner(), parked[from]!, to)
          expect([from, to, res.status, res.body.code]).toEqual([from, to, 409, 'BAD_TRANSITION'])
          refused++
        }
      }
      expect(refused).toBe(64 - 9)
      for (const s of ORDER_STATUSES) expect((await db.order.findUniqueOrThrow({ where: { id: parked[s]! } })).status).toBe(s)
    })

    it('cancels once: stock and promo use come back exactly once, a second cancel is BAD_TRANSITION', async () => {
      const promo = await makePromo(db, { code: 'TEN', type: 'PERCENT', value: 10, maxUses: 10 })
      const { id, number } = await newOrder(
        [
          { variantId: v('U27-1'), quantity: 2 },
          { variantId: v('LAT-1'), quantity: 3 },
        ],
        { promoCode: 'TEN' },
      )
      await advance(owner(), id, 'CONFIRMED', 'PACKED')
      expect(await stockOf(db, v('U27-1'))).toBe(10)
      expect((await db.discountCode.findUniqueOrThrow({ where: { id: promo.id } })).usedCount).toBe(1)

      const cancelled = await moveReq(owner(), id, 'CANCELLED', { note: 'Customer changed their mind' })
      expect(cancelled.status).toBe(200)
      expect(cancelled.body).toMatchObject({ status: 'CANCELLED', allowedNext: [], profit: 0 })
      expect(await stockOf(db, v('U27-1'))).toBe(12)
      expect(await stockOf(db, v('LAT-1'))).toBe(20)
      expect((await db.discountCode.findUniqueOrThrow({ where: { id: promo.id } })).usedCount).toBe(0)
      const restocks = await db.stockMovement.findMany({ where: { orderId: id, type: 'CANCEL_RESTOCK' } })
      expect(restocks.map((m) => m.quantity).sort()).toEqual([2, 3])
      expect(restocks.every((m) => m.userId === f.team.ids.owner)).toBe(true)

      const again = await moveReq(owner(), id, 'CANCELLED')
      expect(again.status).toBe(409)
      expect(again.body.code).toBe('BAD_TRANSITION')
      expect(await stockOf(db, v('U27-1'))).toBe(12)
      expect((await db.discountCode.findUniqueOrThrow({ where: { id: promo.id } })).usedCount).toBe(0)
      expect(outbox(app).find((m) => m.subject === `Order ${number} cancelled`)?.text).toContain('Customer changed their mind')
    })

    it('lets only one of two parallel cancels (or a cancel racing a ship) win', async () => {
      const { id } = await newOrder([{ variantId: v('U27-1'), quantity: 1 }])
      await advance(owner(), id, 'CONFIRMED', 'PACKED')
      const results = await Promise.all([
        moveReq(f.team.owner, id, 'CANCELLED'),
        moveReq(f.team.manager, id, 'CANCELLED'),
        moveReq(f.team.staff, id, 'SHIPPED'),
      ])
      expect(results.filter((r) => r.status === 200)).toHaveLength(1)
      for (const r of results.filter((x) => x.status !== 200)) expect(r.body.code).toBe('BAD_TRANSITION')
      const final = await db.order.findUniqueOrThrow({ where: { id } })
      expect(await stockOf(db, v('U27-1'))).toBe(final.status === 'CANCELLED' ? 12 : 11)
      expect(await db.stockMovement.count({ where: { orderId: id, type: 'CANCEL_RESTOCK' } })).toBe(final.status === 'CANCELLED' ? 1 : 0)
      expect(await db.orderEvent.count({ where: { orderId: id } })).toBe(4)
    })

    it('keeps a private note off the shopper timeline but still shows the step', async () => {
      const { id } = await newOrder()
      const res = await moveReq(owner(), id, 'CONFIRMED', { note: 'Customer sounded unsure', visibleToCustomer: false })
      const events = (res.body as OrderDetail).events
      expect(events.slice(1)).toEqual([
        expect.objectContaining({ status: 'CONFIRMED', note: null, visibleToCustomer: true }),
        expect.objectContaining({ status: 'CONFIRMED', note: 'Customer sounded unsure', visibleToCustomer: false }),
      ])
      expect(outbox(app).find((m) => m.subject.endsWith('confirmed'))!.text).not.toContain('unsure')
    })
  })

  describe('notes and payment', () => {
    it('adds notes at the current status (private by default) with an audit row', async () => {
      const { id } = await newOrder()
      const res = await f.team.staff.post(`/orders/${id}/notes`).set(CSRF).send({ note: 'Asked to deliver after 5pm' })
      expect(res.status).toBe(200)
      expect(res.body.events.at(-1)).toMatchObject({ status: 'PENDING', note: 'Asked to deliver after 5pm', visibleToCustomer: false, by: { id: f.team.ids.staff } })
      const pub = await f.team.staff.post(`/orders/${id}/notes`).set(CSRF).send({ note: 'Delayed by one day', visibleToCustomer: true })
      expect(pub.body.events.at(-1)).toMatchObject({ visibleToCustomer: true })
      expect(await db.auditLog.count({ where: { entityId: id, action: 'order.note' } })).toBe(2)
      expect((await f.team.staff.post(`/orders/${id}/notes`).set(CSRF).send({ note: '' })).status).toBe(400)
    })

    it('marks cash received only once the order has shipped, and only once', async () => {
      const { id } = await newOrder()
      const pay = () => owner().post(`/orders/${id}/payment`).set(CSRF).send({ status: 'PAID' })
      for (const s of ['PENDING', 'CONFIRMED', 'PACKED'] as OrderStatus[]) {
        if (s !== 'PENDING') await advance(owner(), id, s)
        const res = await pay()
        expect([s, res.status, res.body.code]).toEqual([s, 409, 'BAD_PAYMENT'])
      }
      await advance(owner(), id, 'SHIPPED')
      const ok = await pay()
      expect(ok.status).toBe(200)
      expect(ok.body.paymentStatus).toBe('PAID')
      expect(ok.body.events.at(-1)).toMatchObject({ status: 'SHIPPED', note: 'Payment received', visibleToCustomer: false })
      const twice = await pay()
      expect(twice.status).toBe(409)
      expect(twice.body.code).toBe('BAD_PAYMENT')
      expect(await db.auditLog.count({ where: { entityId: id, action: 'order.payment' } })).toBe(1)
    })

    it('refuses payment on a cancelled order and any status other than PAID', async () => {
      const { id } = await newOrder()
      await advance(owner(), id, 'CANCELLED')
      expect((await owner().post(`/orders/${id}/payment`).set(CSRF).send({ status: 'PAID' })).body.code).toBe('BAD_PAYMENT')
      const refunded = await owner().post(`/orders/${id}/payment`).set(CSRF).send({ status: 'REFUNDED' })
      expect(refunded.status).toBe(400)
      expect(refunded.body.code).toBe('VALIDATION')
    })

    it('marks cash received on delivered orders', async () => {
      const { id } = await newOrder()
      await advance(owner(), id, ...TO_DELIVERED)
      expect((await owner().post(`/orders/${id}/payment`).set(CSRF).send({ status: 'PAID' })).body.paymentStatus).toBe('PAID')
    })
  })

  describe('GET /orders', () => {
    async function seedOrders() {
      const a = await newOrder([{ variantId: v('U27-1'), quantity: 1 }], { address: { name: 'Ali Raza', phone: '0301 1111111', email: 'ali@mail.com', city: 'Karachi', province: 'Sindh' } })
      const b = await newOrder([{ variantId: v('LAT-1'), quantity: 2 }], { address: { name: 'Sara Ahmed', phone: '0302 2222222', email: 'sara@mail.com' } })
      const c = await newOrder([{ variantId: v('AW-1'), quantity: 1 }], { address: { name: 'Bilal Khan', phone: '0303 3333333', email: '' } })
      const d = await newOrder([{ variantId: v('PA-1'), quantity: 3 }], { address: { name: 'Ali Raza', phone: '0301 1111111' } })
      await advance(owner(), b.id, 'CONFIRMED')
      await advance(owner(), c.id, 'CANCELLED')
      await advance(owner(), d.id, ...TO_DELIVERED)
      await owner().post(`/orders/${d.id}/payment`).set(CSRF).send({ status: 'PAID' })
      // spread creation dates: a oldest … d newest
      const base = new Date('2026-11-01T10:00:00Z').getTime()
      for (const [i, o] of [a, b, c, d].entries()) await db.order.update({ where: { id: o.id }, data: { createdAt: new Date(base + i * 86_400_000) } })
      return { a, b, c, d }
    }

    it('lists newest first with status counts, item counts and customer', async () => {
      const { a, b, c, d } = await seedOrders()
      const res = await f.team.staff.get('/orders')
      expect(res.status).toBe(200)
      expect(res.body).toMatchObject({ total: 4, page: 1, pageSize: 50 })
      expect(res.body.items.map((o: OrderListItem) => o.number)).toEqual([d.number, c.number, b.number, a.number])
      expect(res.body.items[0]).toEqual<OrderListItem>({
        id: d.id,
        number: d.number,
        status: 'DELIVERED',
        paymentStatus: 'PAID',
        customer: { id: expect.any(String), name: 'Ali Raza', phone: '+923011111111' },
        city: 'Lahore',
        itemCount: 3,
        total: 900_000_00,
        hasOpenReturn: false,
        createdAt: '2026-11-04T10:00:00.000Z',
      })
      expect(res.body.counts).toEqual({ PENDING: 1, CONFIRMED: 1, PACKED: 0, SHIPPED: 0, OUT_FOR_DELIVERY: 0, DELIVERED: 1, CANCELLED: 1, RETURNED: 0 })
      expect(allKeys(res.body).has('unitCost')).toBe(false)
    })

    it('filters by status (counts stay for every tab), payment, customer, dates and returns', async () => {
      const { a, b, c, d } = await seedOrders()
      const numbers = async (qs: string) => {
        const res = await owner().get(`/orders?${qs}`)
        expect(res.status).toBe(200)
        return { numbers: res.body.items.map((o: OrderListItem) => o.number).sort(), counts: res.body.counts, total: res.body.total }
      }
      const pending = await numbers('status=PENDING')
      expect(pending.numbers).toEqual([a.number])
      expect(pending.counts.CANCELLED).toBe(1)
      expect((await numbers('paymentStatus=PAID')).numbers).toEqual([d.number])
      const customerId = (await db.order.findUniqueOrThrow({ where: { id: a.id } })).customerId
      expect((await numbers(`customerId=${customerId}`)).numbers).toEqual([a.number, d.number].sort())
      // PKT days: 2026-11-02 and 2026-11-03 (15:00 local)
      expect((await numbers('from=2026-11-02&to=2026-11-03')).numbers).toEqual([b.number, c.number].sort())
      expect((await numbers('from=2026-11-04')).numbers).toEqual([d.number])
      expect((await numbers('hasReturn=true')).total).toBe(0)
      expect((await numbers('hasReturn=false')).total).toBe(4)
      expect((await owner().get('/orders?status=NOPE')).status).toBe(400)
      expect((await owner().get('/orders?from=yesterday')).status).toBe(400)
    })

    it('searches number, name, phone (any format), email and SKU', async () => {
      const { a, b, c, d } = await seedOrders()
      const search = async (q: string) =>
        ((await owner().get(`/orders?q=${encodeURIComponent(q)}`)).body.items as OrderListItem[]).map((o) => o.number).sort()
      expect(await search(b.number.toLowerCase())).toEqual([b.number])
      expect(await search('ali raza')).toEqual([a.number, d.number].sort())
      expect(await search('0302-2222222')).toEqual([b.number])
      expect(await search('+92 303 3333333')).toEqual([c.number])
      expect(await search('SARA@MAIL')).toEqual([b.number])
      expect(await search('aw-1')).toEqual([c.number])
      expect(await search('nothing-matches')).toEqual([])
      expect(await search('50%_')).toEqual([])
    })

    it('sorts by total and number and pages without repeats', async () => {
      const { a, b, c, d } = await seedOrders()
      const byTotal = (await owner().get('/orders?sort=total:asc')).body.items.map((o: OrderListItem) => o.total)
      expect(byTotal).toEqual([...byTotal].sort((x: number, y: number) => x - y))
      const byNumber = (await owner().get('/orders?sort=number:asc')).body.items.map((o: OrderListItem) => o.number)
      expect(byNumber).toEqual([a.number, b.number, c.number, d.number])
      const p1 = (await owner().get('/orders?pageSize=3&page=1')).body
      const p2 = (await owner().get('/orders?pageSize=3&page=2')).body
      expect(p1.items).toHaveLength(3)
      expect(p2.items).toHaveLength(1)
      expect(p2.total).toBe(4)
      expect(new Set([...p1.items, ...p2.items].map((o: OrderListItem) => o.id)).size).toBe(4)
      // unknown sort falls back to newest first
      expect((await owner().get('/orders?sort=profit:desc')).body.items[0].number).toBe(d.number)
    })
  })
})
