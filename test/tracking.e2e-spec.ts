import type { INestApplication } from '@nestjs/common'
import request from 'supertest'
import type { ShopperOrder, TrackingView } from '../src/shared'
import { createApp } from '../src/create-app'
import { PrismaService } from '../src/prisma/prisma.service'
import { CSRF, registerShopper, startApp } from './helpers'
import { PHONE, advance, buildOrdersFixture, moveReq, orderIdOf, placeOrder } from './orders-fixture'
import { allKeys } from './store-fixture'
import type { StoreFixture } from './store-fixture'

describe('Order tracking and my orders', () => {
  let app: INestApplication
  let db: PrismaService
  let f: StoreFixture
  const v = (sku: string) => f.variants[sku]
  const track = (number: string, phone: string) => request(app.getHttpServer()).get('/track').query({ number, phone })

  beforeAll(async () => {
    ;({ app, db } = await startApp())
  })
  beforeEach(async () => {
    f = await buildOrdersFixture(app, db)
  })
  afterAll(async () => {
    await app.close()
  })

  describe('GET /track', () => {
    it('shows the order to anyone with number + phone: shopper events only, address hint, no costs', async () => {
      const placed = await placeOrder(app, [
        { variantId: v('U27-1'), quantity: 2 },
        { variantId: v('SCAR-32'), quantity: 1 },
      ])
      const id = await orderIdOf(db, placed.number)
      await advance(f.team.owner, id, 'CONFIRMED', 'PACKED')
      await f.team.owner.post(`/orders/${id}/notes`).set(CSRF).send({ note: 'Internal: customer is VIP' })
      await moveReq(f.team.owner, id, 'SHIPPED', { courier: 'TCS', trackingNumber: 'TCS-1', note: 'On the evening truck' })

      const res = await track(placed.number.toLowerCase(), '0300-1234567')
      expect(res.status).toBe(200)
      expect(res.headers['cache-control']).toBe('no-store')
      const t = res.body as TrackingView
      expect(t).toMatchObject({
        number: placed.number,
        status: 'SHIPPED',
        paymentStatus: 'UNPAID',
        courier: 'TCS',
        trackingNumber: 'TCS-1',
        subtotal: 900_000_00,
        discount: 0,
        shippingFee: 0,
        total: 900_000_00,
        shipTo: { name: 'Hina Khan', addressHint: 'House 12, Street …', city: 'Lahore', province: 'Punjab' },
        canRequestReturn: false,
        returns: [],
      })
      expect(t.events.map((e) => [e.status, e.note])).toEqual([
        ['PENDING', 'Order placed'],
        ['CONFIRMED', null],
        ['PACKED', null],
        ['SHIPPED', 'On the evening truck'],
      ])
      expect(t.items).toEqual([
        expect.objectContaining({ productName: 'UltraSharp U27', quantity: 2, unitPrice: 150_000_00, lineTotal: 300_000_00, returnableQuantity: 0 }),
        expect.objectContaining({ productName: 'Strix Scar 16', quantity: 1, unitPrice: 600_000_00, returnableQuantity: 0 }),
      ])
      expect(JSON.stringify(t)).not.toContain('VIP')
      expect(JSON.stringify(t)).not.toContain('DHA Phase 5')
      const keys = allKeys(t)
      for (const k of ['unitCost', 'profit', 'customerId', 'by', 'userId', 'email', 'phone', 'visibleToCustomer']) expect(keys.has(k)).toBe(false)
    })

    it('answers the same 404 for a wrong phone and a wrong number', async () => {
      const placed = await placeOrder(app, [{ variantId: v('U27-1'), quantity: 1 }])
      const wrongPhone = await track(placed.number, '0300 7654321')
      const wrongNumber = await track('NX-99999', PHONE)
      expect(wrongPhone.status).toBe(404)
      expect(wrongNumber.status).toBe(404)
      expect(wrongPhone.body).toEqual(wrongNumber.body)
      expect(wrongPhone.body).toEqual({ statusCode: 404, code: 'NOT_FOUND', message: 'We could not find an order with that number and phone' })
    })

    it('validates the number and phone format', async () => {
      const res = await track('10042', 'abc')
      expect(res.status).toBe(400)
      expect(Object.keys(res.body.fields).sort()).toEqual(['number', 'phone'])
      expect((await request(app.getHttpServer()).get('/track')).status).toBe(400)
    })
  })

  describe('/account/orders', () => {
    it("lists only the shopper's own orders, newest first, including guest orders made with their phone before signing up", async () => {
      const guest = await placeOrder(app, [{ variantId: v('U27-1'), quantity: 1 }])
      const { agent, customer } = await registerShopper(app)
      const mine = await placeOrder(agent, [
        { variantId: v('LAT-1'), quantity: 2 },
        { variantId: v('PA-1'), quantity: 1 },
      ])
      const stranger = await placeOrder(app, [{ variantId: v('AW-1'), quantity: 1 }], { address: { phone: '0345 0000000', name: 'Someone Else' } })
      await db.order.update({ where: { number: guest.number }, data: { createdAt: new Date(Date.now() - 86_400_000) } })

      const res = await agent.get('/account/orders')
      expect(res.status).toBe(200)
      expect(res.headers['cache-control']).toBe('no-store')
      expect(res.body.items).toEqual<ShopperOrder[]>([
        { number: mine.number, status: 'PENDING', total: 1_000_000_00, itemCount: 3, firstItem: { productName: expect.any(String), image: expect.any(String) }, placedAt: expect.any(String) },
        { number: guest.number, status: 'PENDING', total: 150_000_00, itemCount: 1, firstItem: { productName: 'UltraSharp U27', image: expect.any(String) }, placedAt: expect.any(String) },
      ])
      expect((await db.order.findUniqueOrThrow({ where: { number: guest.number } })).customerId).toBe(customer.id)

      const own = await agent.get(`/account/orders/${mine.number}`)
      expect(own.status).toBe(200)
      expect(own.body.number).toBe(mine.number)
      expect(allKeys(own.body).has('unitCost')).toBe(false)

      const other = await agent.get(`/account/orders/${stranger.number}`)
      const missing = await agent.get('/account/orders/NX-99999')
      expect(other.status).toBe(404)
      expect(other.body).toEqual(missing.body)
      expect(JSON.stringify(other.body)).not.toContain('Someone')
    })

    it('needs a shopper session (an admin cookie is not one)', async () => {
      expect((await request(app.getHttpServer()).get('/account/orders')).status).toBe(401)
      expect((await f.team.owner.get('/account/orders')).status).toBe(401)
      expect((await request(app.getHttpServer()).get('/account/orders').set('Cookie', 'nc_at=forged')).status).toBe(401)
    })
  })
})

// Own app instance with the production limit (20 per minute per IP on /track and on POST /returns, separately).
describe('Tracking rate limit', () => {
  let app: INestApplication

  beforeAll(async () => {
    app = await createApp({ loginLimit: 1000 })
  })
  afterAll(async () => {
    await app.close()
  })

  it('answers the 21st lookup in a minute with 429, and limits POST /returns on its own count', async () => {
    const look = () => request(app.getHttpServer()).get('/track').query({ number: 'NX-99999', phone: PHONE })
    for (let i = 0; i < 20; i++) expect((await look()).status).toBe(404)
    const over = await look()
    expect(over.status).toBe(429)
    expect(over.body.code).toBe('RATE_LIMITED')

    const ask = () =>
      request(app.getHttpServer())
        .post('/returns')
        .set(CSRF)
        .send({ number: 'NX-99999', phone: PHONE, reason: 'The screen arrived cracked', items: [{ orderItemId: 'x', quantity: 1 }] })
    for (let i = 0; i < 20; i++) expect((await ask()).status).toBe(404)
    expect((await ask()).status).toBe(429)
  })
})
