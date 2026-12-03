import type { INestApplication } from '@nestjs/common'
import request from 'supertest'
import type { CheckoutQuote } from '../src/shared'
import { createApp } from '../src/create-app'
import { PrismaService } from '../src/prisma/prisma.service'
import { CSRF, outbox, registerShopper, startApp } from './helpers'
import { ADDRESS, PHONE, buildOrdersFixture, checkoutReq, makePromo, placeOrder, quoteReq, setShipping, stockOf } from './orders-fixture'
import type { StoreFixture } from './store-fixture'

const IMG = (name: string) => `https://res.cloudinary.com/demo/image/upload/v1/products/${name}.png`

describe('Checkout (cash on delivery)', () => {
  let app: INestApplication
  let db: PrismaService
  let f: StoreFixture
  const v = (sku: string) => f.variants[sku]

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

  describe('POST /checkout/quote', () => {
    it('prices lines from the database with free delivery over the default threshold', async () => {
      const res = await quoteReq(app, [
        { variantId: v('SCAR-32'), quantity: 2 },
        { variantId: v('U27-1'), quantity: 1 },
      ])
      expect(res.status).toBe(200)
      expect(res.headers['cache-control']).toBe('no-store')
      expect(res.body).toEqual<CheckoutQuote>({
        lines: [
          { variantId: v('SCAR-32'), productName: 'Strix Scar 16', variantName: 'Scar 32GB', sku: 'SCAR-32', image: IMG('scar-front'), price: 600_000_00, quantity: 2, lineTotal: 1_200_000_00 },
          { variantId: v('U27-1'), productName: 'UltraSharp U27', variantName: 'U27-1', sku: 'U27-1', image: IMG('default'), price: 150_000_00, quantity: 1, lineTotal: 150_000_00 },
        ],
        subtotal: 1_350_000_00,
        discount: 0,
        shippingFee: 0,
        total: 1_350_000_00,
        promo: null,
        freeShippingGap: 0,
      })
    })

    it('charges the flat fee under the threshold and reports the gap', async () => {
      await setShipping(db, 500_00, 400_000_00)
      const one = await quoteReq(app, [{ variantId: v('U27-1'), quantity: 1 }])
      expect(one.body).toMatchObject({ subtotal: 150_000_00, shippingFee: 500_00, total: 150_500_00, freeShippingGap: 250_000_00 })
      const three = await quoteReq(app, [{ variantId: v('U27-1'), quantity: 3 }])
      expect(three.body).toMatchObject({ subtotal: 450_000_00, shippingFee: 0, total: 450_000_00, freeShippingGap: 0 })
    })

    it('never makes delivery free when freeOver is 0 (and charges nothing when the fee is 0 too)', async () => {
      await setShipping(db, 700_00, 0)
      const big = await quoteReq(app, [{ variantId: v('SCAR-32'), quantity: 2 }])
      expect(big.body).toMatchObject({ subtotal: 1_200_000_00, shippingFee: 700_00, total: 1_200_700_00, freeShippingGap: 0 })
      const placed = await placeOrder(app, [{ variantId: v('U27-1'), quantity: 1 }])
      expect(placed.total).toBe(150_700_00)
      expect(await db.order.findUniqueOrThrow({ where: { number: placed.number } })).toMatchObject({ shippingFee: 700_00, total: 150_700_00 })
      await setShipping(db, 0, 0)
      expect((await quoteReq(app, [{ variantId: v('U27-1'), quantity: 1 }])).body).toMatchObject({ shippingFee: 0, total: 150_000_00, freeShippingGap: 0 })
    })

    it('reads the fee the admin saved through PUT /content/shipping', async () => {
      const saved = await f.team.owner.put('/content/shipping').set(CSRF).send({ flatFee: 250_00, freeOver: 200_000_00 })
      expect(saved.status).toBe(200)
      expect((await quoteReq(app, [{ variantId: v('U27-1'), quantity: 1 }])).body).toMatchObject({ shippingFee: 250_00, total: 150_250_00, freeShippingGap: 50_000_00 })
      // Back to the default (Rs 500, free over Rs 100,000)
      await f.team.owner.delete('/content/shipping').set(CSRF)
      expect((await quoteReq(app, [{ variantId: v('U27-1'), quantity: 1 }])).body).toMatchObject({ shippingFee: 0, total: 150_000_00 })
    })

    it.each([
      ['a negative fee', { flatFee: -1, freeOver: 0 }],
      ['a string', 'free'],
      ['a missing field', { flatFee: 0 }],
      ['fractions', { flatFee: 10.5, freeOver: 0 }],
    ])('falls back to the default delivery fee when the stored row is broken (%s)', async (_why, value) => {
      await db.siteContent.create({ data: { key: 'shipping', value } })
      const low = await quoteReq(app, [{ variantId: v('U27-1'), quantity: 1 }])
      expect(low.body).toMatchObject({ shippingFee: 0, total: 150_000_00 })
      await db.variant.update({ where: { id: v('U27-1') }, data: { price: 50_000_00 } })
      const under = await quoteReq(app, [{ variantId: v('U27-1'), quantity: 1 }])
      expect(under.body).toMatchObject({ subtotal: 50_000_00, shippingFee: 500_00, total: 50_500_00, freeShippingGap: 50_000_00 })
    })

    it('decides delivery on the subtotal after the discount', async () => {
      await setShipping(db, 500_00, 400_000_00)
      await makePromo(db, { code: 'BIG100K', type: 'FIXED', value: 100_000_00 })
      const res = await quoteReq(app, [{ variantId: v('U27-1'), quantity: 3 }], 'big100k')
      expect(res.body).toMatchObject({ subtotal: 450_000_00, discount: 100_000_00, shippingFee: 500_00, total: 350_500_00, freeShippingGap: 50_000_00 })
      expect(res.body.promo).toEqual({ code: 'BIG100K', description: 'Rs 100,000 off' })
    })

    it('applies PERCENT (floored) and FIXED (capped at the subtotal) codes', async () => {
      await makePromo(db, { code: 'NIGHT7', type: 'PERCENT', value: 7, minSubtotal: 100_000_00 })
      await makePromo(db, { code: 'HUGE', type: 'FIXED', value: 9_000_000_00 })
      // 150,000.01 Rs: 7% = 1,050,000.07 paisa → floored
      await db.variant.update({ where: { id: v('U27-1') }, data: { price: 150_000_01 } })
      const pct = await quoteReq(app, [{ variantId: v('U27-1'), quantity: 1 }], 'NIGHT7')
      expect(pct.body).toMatchObject({ subtotal: 150_000_01, discount: 1_050_000, total: 150_000_01 - 1_050_000 })
      expect(pct.body.promo.description).toBe('7% off orders of Rs 100,000 or more')
      const fixed = await quoteReq(app, [{ variantId: v('U27-1'), quantity: 1 }], 'HUGE')
      expect(fixed.body).toMatchObject({ discount: 150_000_01, total: 500_00, shippingFee: 500_00 })
    })

    it.each([
      ['unknown', { code: 'OTHER', type: 'FIXED' as const, value: 100 }, 'NOPE', 'does not exist'],
      ['inactive', { code: 'OFF', type: 'FIXED' as const, value: 100, active: false }, 'OFF', 'no longer active'],
      ['not started', { code: 'SOON', type: 'FIXED' as const, value: 100, startsAt: new Date(Date.now() + 86_400_000) }, 'SOON', 'not active yet'],
      ['expired', { code: 'OLD', type: 'FIXED' as const, value: 100, endsAt: new Date(Date.now() - 1000) }, 'OLD', 'expired'],
      ['used up', { code: 'GONE', type: 'FIXED' as const, value: 100, maxUses: 3, usedCount: 3 }, 'GONE', 'fully used'],
      ['below minimum', { code: 'MIN', type: 'FIXED' as const, value: 100, minSubtotal: 200_000_00 }, 'MIN', 'Spend at least Rs 200,000'],
    ])('answers 400 INVALID_PROMO for a code that is %s', async (_why, promo, typed, says) => {
      await makePromo(db, promo)
      const res = await quoteReq(app, [{ variantId: v('U27-1'), quantity: 1 }], typed)
      expect(res.status).toBe(400)
      expect(res.body.code).toBe('INVALID_PROMO')
      expect(res.body.message).toContain(says)
      expect(res.body.fields.promoCode).toContain(says)
      // the same reason on checkout
      const co = await checkoutReq(app, { ...ADDRESS, lines: [{ variantId: v('U27-1'), quantity: 1 }], promoCode: typed, expectedTotal: 150_000_00 })
      expect(co.status).toBe(400)
      expect(co.body.code).toBe('INVALID_PROMO')
      expect(await db.order.count()).toBe(0)
    })

    it('cuts lines to what is in stock and leaves out unavailable ones', async () => {
      const res = await quoteReq(app, [
        { variantId: v('SCAR-64'), quantity: 5 },
        { variantId: v('TUF-1'), quantity: 1 },
        { variantId: v('DRAFT-1'), quantity: 1 },
      ])
      expect(res.status).toBe(200)
      expect(res.body.lines).toEqual([expect.objectContaining({ sku: 'SCAR-64', quantity: 2, lineTotal: 1_500_000_00 })])
      expect(res.body.subtotal).toBe(1_500_000_00)
    })

    it('validates the body and needs the CSRF header', async () => {
      expect((await quoteReq(app, [])).status).toBe(400)
      const bad = await request(app.getHttpServer()).post('/checkout/quote').set(CSRF).send({ lines: [{ variantId: v('U27-1'), quantity: 10 }] })
      expect(bad.status).toBe(400)
      expect(bad.body.fields['lines.0.quantity']).toBeDefined()
      const noCsrf = await request(app.getHttpServer()).post('/checkout/quote').send({ lines: [{ variantId: v('U27-1'), quantity: 1 }] })
      expect(noCsrf.status).toBe(403)
      expect(noCsrf.body.code).toBe('CSRF')
    })
  })

  describe('POST /checkout', () => {
    it('places a guest order: number, totals, stock, items snapshot, first event, customer and email', async () => {
      const lines = [
        { variantId: v('SCAR-32'), quantity: 2 },
        { variantId: v('U27-1'), quantity: 1 },
      ]
      const placed = await placeOrder(app, lines, { address: { note: 'Call before coming', postalCode: '54000' } })
      expect(placed).toMatchObject({ number: 'NX-10001', total: 1_350_000_00, trackUrl: `/track?number=NX-10001&phone=${encodeURIComponent(PHONE)}` })

      expect(await stockOf(db, v('SCAR-32'))).toBe(8)
      expect(await stockOf(db, v('U27-1'))).toBe(11)
      const order = await db.order.findUniqueOrThrow({ where: { number: 'NX-10001' }, include: { items: { orderBy: { sku: 'asc' } }, events: true, customer: true } })
      expect(order).toMatchObject({
        status: 'PENDING',
        paymentStatus: 'UNPAID',
        subtotal: 1_350_000_00,
        discountTotal: 0,
        shippingFee: 0,
        total: 1_350_000_00,
        shipName: 'Hina Khan',
        shipPhone: PHONE,
        shipEmail: 'hina.k@mail.com',
        shipCity: 'Lahore',
        shipProvince: 'Punjab',
        shipPostalCode: '54000',
        customerNote: 'Call before coming',
      })
      expect(order.items).toEqual([
        expect.objectContaining({ sku: 'SCAR-32', productName: 'Strix Scar 16', variantName: 'Scar 32GB', imageUrl: IMG('scar-front'), unitPrice: 600_000_00, unitCost: 480_000_00, quantity: 2, lineTotal: 1_200_000_00 }),
        expect.objectContaining({ sku: 'U27-1', unitPrice: 150_000_00, unitCost: 120_000_00, quantity: 1 }),
      ])
      expect(order.events).toEqual([expect.objectContaining({ status: 'PENDING', note: 'Order placed', visibleToCustomer: true, userId: null })])
      expect(order.customer).toMatchObject({ name: 'Hina Khan', phone: PHONE, email: 'hina.k@mail.com', passwordHash: null })

      const moves = await db.stockMovement.findMany({ where: { orderId: order.id }, orderBy: { quantity: 'asc' } })
      expect(moves.map((m) => [m.type, m.quantity])).toEqual([
        ['SALE', -2],
        ['SALE', -1],
      ])

      const mail = outbox(app).find((m) => m.to === 'hina.k@mail.com')!
      expect(mail.subject).toContain('NX-10001')
      const link = `http://localhost:5188/track?number=NX-10001&phone=%2B923001234567`
      expect(mail.text).toContain(link)
      expect(mail.html).toContain(link.replace(/&/g, '&amp;'))
      expect(mail.text).toContain('Strix Scar 16')
      expect(mail.text).toContain('Rs 1,350,000')
    })

    it('numbers orders from the sequence', async () => {
      const a = await placeOrder(app, [{ variantId: v('U27-1'), quantity: 1 }])
      const b = await placeOrder(app, [{ variantId: v('U27-1'), quantity: 1 }])
      expect([a.number, b.number]).toEqual(['NX-10001', 'NX-10002'])
    })

    it('reuses the guest customer by phone and never takes an email that belongs to someone else', async () => {
      await placeOrder(app, [{ variantId: v('U27-1'), quantity: 1 }], { address: { email: '' } })
      const first = await db.customer.findUniqueOrThrow({ where: { phone: PHONE } })
      expect(first.email).toBeNull()

      await db.customer.create({ data: { name: 'Other', phone: '+923339998877', email: 'taken@mail.com' } })
      await placeOrder(app, [{ variantId: v('U27-1'), quantity: 1 }], { address: { name: 'Hina K.', email: 'taken@mail.com' } })
      expect(await db.customer.count({ where: { phone: PHONE } })).toBe(1)
      const again = await db.customer.findUniqueOrThrow({ where: { phone: PHONE } })
      expect(again).toMatchObject({ id: first.id, name: 'Hina Khan', email: null })

      await placeOrder(app, [{ variantId: v('U27-1'), quantity: 1 }], { address: { email: 'mine@mail.com' } })
      expect((await db.customer.findUniqueOrThrow({ where: { phone: PHONE } })).email).toBe('mine@mail.com')
      // once set, a later order does not replace it — but the order keeps its own email
      const later = await placeOrder(app, [{ variantId: v('U27-1'), quantity: 1 }], { address: { email: 'new@mail.com' } })
      expect((await db.customer.findUniqueOrThrow({ where: { phone: PHONE } })).email).toBe('mine@mail.com')
      expect((await db.order.findUniqueOrThrow({ where: { number: later.number } })).shipEmail).toBe('new@mail.com')
      expect(await db.order.count({ where: { customerId: first.id } })).toBe(4)
    })

    it('links a signed-in shopper even when the form phone differs, and emails the account when the form has no email', async () => {
      const { agent, customer } = await registerShopper(app)
      const placed = await placeOrder(agent, [{ variantId: v('U27-1'), quantity: 1 }], { address: { phone: '0321 7654321', email: '' } })
      const order = await db.order.findUniqueOrThrow({ where: { number: placed.number } })
      expect(order.customerId).toBe(customer.id)
      expect(order.shipPhone).toBe('+923217654321')
      expect(await db.customer.count({ where: { phone: '+923217654321' } })).toBe(0)
      expect(outbox(app).some((m) => m.to === 'hina@mail.com' && m.subject.includes(placed.number))).toBe(true)
    })

    it('treats a forged or expired shopper cookie as a guest', async () => {
      const res = await request(app.getHttpServer())
        .post('/checkout')
        .set(CSRF)
        .set('Cookie', 'nc_at=not-a-real-token')
        .send({ ...ADDRESS, lines: [{ variantId: v('U27-1'), quantity: 1 }], expectedTotal: 150_000_00 })
      expect(res.status).toBe(201)
      const order = await db.order.findUniqueOrThrow({ where: { number: res.body.number }, include: { customer: true } })
      expect(order.customer.phone).toBe(PHONE)
    })

    it('counts promo use once and stores the discount', async () => {
      const promo = await makePromo(db, { code: 'NIGHT10', type: 'PERCENT', value: 10, maxUses: 5 })
      const placed = await placeOrder(app, [{ variantId: v('U27-1'), quantity: 2 }], { promoCode: 'night10' })
      expect(placed.total).toBe(270_000_00)
      const order = await db.order.findUniqueOrThrow({ where: { number: placed.number } })
      expect(order).toMatchObject({ subtotal: 300_000_00, discountTotal: 30_000_00, total: 270_000_00, discountCodeId: promo.id })
      expect((await db.discountCode.findUniqueOrThrow({ where: { id: promo.id } })).usedCount).toBe(1)
    })

    it('gives the last promo use to exactly one of two parallel checkouts', async () => {
      const promo = await makePromo(db, { code: 'LAST1', type: 'FIXED', value: 1_000_00, maxUses: 1 })
      const body = (phone: string) => ({ ...ADDRESS, phone, lines: [{ variantId: v('U27-1'), quantity: 1 }], promoCode: 'LAST1', expectedTotal: 149_000_00 })
      const results = await Promise.all([checkoutReq(app, body('0300 1111111')), checkoutReq(app, body('0300 2222222'))])
      const statuses = results.map((r) => r.status).sort()
      expect(statuses).toEqual([201, 400])
      expect(results.find((r) => r.status === 400)!.body).toMatchObject({ code: 'INVALID_PROMO', fields: { promoCode: expect.stringContaining('fully used') } })
      expect((await db.discountCode.findUniqueOrThrow({ where: { id: promo.id } })).usedCount).toBe(1)
      expect(await db.order.count()).toBe(1)
      expect(await stockOf(db, v('U27-1'))).toBe(11)
    })

    it('answers 409 OUT_OF_STOCK with the line path and a fresh quote, and changes nothing', async () => {
      const res = await checkoutReq(app, {
        ...ADDRESS,
        lines: [
          { variantId: v('U27-1'), quantity: 1 },
          { variantId: v('SCAR-64'), quantity: 3 },
          { variantId: v('TUF-1'), quantity: 1 },
        ],
        expectedTotal: 2_400_000_00,
      })
      expect(res.status).toBe(409)
      expect(res.body).toMatchObject({
        statusCode: 409,
        code: 'OUT_OF_STOCK',
        fields: { 'lines.1.quantity': 'Only 2 left', 'lines.2.quantity': 'Out of stock' },
      })
      expect(res.body.fields['lines.0.quantity']).toBeUndefined()
      expect(res.body.quote).toMatchObject({ subtotal: 150_000_00 + 1_500_000_00, lines: [expect.objectContaining({ sku: 'U27-1' }), expect.objectContaining({ sku: 'SCAR-64', quantity: 2 })] })
      expect(await stockOf(db, v('SCAR-64'))).toBe(2)
      expect(await stockOf(db, v('U27-1'))).toBe(12)
      expect(await db.order.count()).toBe(0)
      expect(await db.customer.count()).toBe(0)
    })

    it('reports a variant that is no longer sold, and the 9-per-order cap on merged lines', async () => {
      const res = await checkoutReq(app, {
        ...ADDRESS,
        lines: [
          { variantId: v('DRAFT-1'), quantity: 1 },
          { variantId: v('LAT-1'), quantity: 5 },
          { variantId: v('LAT-1'), quantity: 5 },
        ],
        expectedTotal: 1,
      })
      expect(res.status).toBe(409)
      expect(res.body.fields).toEqual({ 'lines.0.quantity': 'This item is no longer available', 'lines.1.quantity': 'At most 9 per order' })
    })

    it('answers 409 PRICE_CHANGED with the new quote after an admin price change', async () => {
      const q = await quoteReq(app, [{ variantId: v('U27-1'), quantity: 1 }])
      await db.variant.update({ where: { id: v('U27-1') }, data: { price: 155_000_00 } })
      const res = await checkoutReq(app, { ...ADDRESS, lines: [{ variantId: v('U27-1'), quantity: 1 }], expectedTotal: q.body.total })
      expect(res.status).toBe(409)
      expect(res.body.code).toBe('PRICE_CHANGED')
      expect(res.body.quote).toMatchObject({ subtotal: 155_000_00, total: 155_000_00 })
      expect(await db.order.count()).toBe(0)
      expect(await stockOf(db, v('U27-1'))).toBe(12)
      // with the new total it goes through
      expect((await checkoutReq(app, { ...ADDRESS, lines: [{ variantId: v('U27-1'), quantity: 1 }], expectedTotal: 155_000_00 })).status).toBe(201)
    })

    it('sells the last unit to exactly one of many parallel checkouts; stock never goes negative', async () => {
      const body = (i: number) => ({ ...ADDRESS, phone: `0300 55500${String(i).padStart(2, '0')}`, lines: [{ variantId: v('X1-1'), quantity: 1 }], expectedTotal: 380_000_00 })
      const results = await Promise.all(Array.from({ length: 6 }, (_, i) => checkoutReq(app, body(i))))
      expect(results.filter((r) => r.status === 201)).toHaveLength(1)
      for (const r of results.filter((x) => x.status !== 201)) expect(r.body.code).toBe('OUT_OF_STOCK')
      expect(await stockOf(db, v('X1-1'))).toBe(0)
      expect(await db.order.count()).toBe(1)
      expect(await db.stockMovement.count({ where: { variantId: v('X1-1'), type: 'SALE' } })).toBe(1)
    })

    it('handles two parallel bags with the same items in different order without deadlocking', async () => {
      const a = { ...ADDRESS, lines: [{ variantId: v('LAT-1'), quantity: 1 }, { variantId: v('U27-1'), quantity: 1 }], expectedTotal: 500_000_00 }
      const b = { ...ADDRESS, phone: '0333 1112223', lines: [{ variantId: v('U27-1'), quantity: 1 }, { variantId: v('LAT-1'), quantity: 1 }], expectedTotal: 500_000_00 }
      const results = await Promise.all([checkoutReq(app, a), checkoutReq(app, b), checkoutReq(app, a), checkoutReq(app, b)])
      expect(results.map((r) => r.status)).toEqual([201, 201, 201, 201])
      expect(await stockOf(db, v('LAT-1'))).toBe(16)
      expect(await stockOf(db, v('U27-1'))).toBe(8)
    })

    it('validates the address form', async () => {
      const res = await checkoutReq(app, { ...ADDRESS, phone: '12345', province: 'Narnia', address: 'short', lines: [], expectedTotal: 0 })
      expect(res.status).toBe(400)
      expect(res.body.code).toBe('VALIDATION')
      expect(Object.keys(res.body.fields)).toEqual(expect.arrayContaining(['phone', 'province', 'address', 'lines']))
    })

    it('needs the CSRF header', async () => {
      const res = await request(app.getHttpServer()).post('/checkout').send({ ...ADDRESS, lines: [{ variantId: v('U27-1'), quantity: 1 }], expectedTotal: 150_000_00 })
      expect(res.status).toBe(403)
      expect(await db.order.count()).toBe(0)
    })
  })
})

// Own app instance with the production limits (10 checkouts / 60 quotes per minute per IP).
describe('Checkout rate limit', () => {
  let app: INestApplication
  let db: PrismaService
  let f: StoreFixture

  beforeAll(async () => {
    app = await createApp({ loginLimit: 1000 })
    db = app.get(PrismaService)
    f = await buildOrdersFixture(app, db)
  })
  afterAll(async () => {
    await app.close()
  })

  it('answers the 11th checkout in a minute with 429', async () => {
    const send = () => checkoutReq(app, { ...ADDRESS, lines: [{ variantId: f.variants['LAT-1'], quantity: 1 }], expectedTotal: 350_000_00 })
    for (let i = 0; i < 10; i++) expect((await send()).status).toBe(201)
    const eleventh = await send()
    expect(eleventh.status).toBe(429)
    expect(eleventh.body.code).toBe('RATE_LIMITED')
    expect(await db.order.count()).toBe(10)
  })
})
