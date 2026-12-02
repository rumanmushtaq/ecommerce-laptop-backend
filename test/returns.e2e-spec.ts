import type { INestApplication } from '@nestjs/common'
import request from 'supertest'
import type { CustomerDetail, OrderDetail, ReturnDto, TrackingView } from '../src/shared'
import type { PrismaService } from '../src/prisma/prisma.service'
import { CSRF, outbox, startApp } from './helpers'
import type { Agent } from './orders-fixture'
import { PHONE, TO_DELIVERED, advance, buildOrdersFixture, checkoutReq, deliveredOrder, orderIdOf, placeOrder, quoteReq, setShipping, stockOf, ADDRESS } from './orders-fixture'
import type { StoreFixture } from './store-fixture'

const REASON = 'The screen has a dead pixel line'

describe('Returns and refunds', () => {
  let app: INestApplication
  let db: PrismaService
  let f: StoreFixture
  const v = (sku: string) => f.variants[sku]
  const owner = () => f.team.owner
  const http = () => request(app.getHttpServer())
  const track = (number: string) => http().get('/track').query({ number, phone: PHONE })
  const ask = (number: string, items: { orderItemId: string; quantity: number }[], phone: string = PHONE) =>
    http().post('/returns').set(CSRF).send({ number, phone, reason: REASON, items })
  const act = (agent: Agent, id: string, step: 'approve' | 'reject' | 'receive' | 'refund', body: Record<string, unknown> = {}) =>
    agent.post(`/returns/${id}/${step}`).set(CSRF).send(body)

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

  async function itemsOf(number: string) {
    const t = (await track(number)).body as TrackingView
    const by = (name: string) => t.items.find((i) => i.productName === name)!.id
    return { t, u27: by('UltraSharp U27'), lat: t.items.find((i) => i.productName === 'Latitude 7450')?.id }
  }

  it('runs the whole life of an order: checkout → track → ship → deliver → pay → return → refund → RETURNED', async () => {
    await setShipping(db, 500_00, 5_000_000_00)
    const lines = [
      { variantId: v('U27-1'), quantity: 2 },
      { variantId: v('LAT-1'), quantity: 1 },
    ]
    // quote → checkout
    const quote = await quoteReq(app, lines)
    expect(quote.body).toMatchObject({ subtotal: 650_000_00, shippingFee: 500_00, total: 650_500_00 })
    const placed = await checkoutReq(app, { ...ADDRESS, lines, expectedTotal: 650_500_00 })
    expect(placed.status).toBe(201)
    const number = placed.body.number as string
    expect(await stockOf(db, v('U27-1'))).toBe(10)
    expect(await stockOf(db, v('LAT-1'))).toBe(19)

    // shopper tracks it
    let t = (await track(number)).body as TrackingView
    expect(t).toMatchObject({ status: 'PENDING', canRequestReturn: false })

    // admin: confirm → pack → ship with courier → deliver → cash received
    const id = await orderIdOf(db, number)
    await advance(owner(), id, 'CONFIRMED', 'PACKED')
    const shipped = await owner().post(`/orders/${id}/status`).set(CSRF).send({ status: 'SHIPPED', courier: 'M&P', trackingNumber: 'MP-9001' })
    expect(shipped.status).toBe(200)
    await advance(owner(), id, 'DELIVERED')
    const paid = await owner().post(`/orders/${id}/payment`).set(CSRF).send({ status: 'PAID' })
    expect(paid.body).toMatchObject({ status: 'DELIVERED', paymentStatus: 'PAID', courier: 'M&P', trackingNumber: 'MP-9001' })

    t = (await track(number)).body as TrackingView
    expect(t).toMatchObject({ status: 'DELIVERED', paymentStatus: 'PAID', canRequestReturn: true })
    expect(t.items.map((i) => i.returnableQuantity)).toEqual([2, 1])

    // shopper asks to return everything
    const { u27, lat } = await itemsOf(number)
    const asked = await ask(number, [
      { orderItemId: u27, quantity: 2 },
      { orderItemId: lat!, quantity: 1 },
    ])
    expect(asked.status).toBe(201)
    expect(asked.body).toEqual({ id: expect.any(String), status: 'REQUESTED' })
    const rid = asked.body.id as string
    t = (await track(number)).body as TrackingView
    expect(t).toMatchObject({ canRequestReturn: false, returns: [{ id: rid, status: 'REQUESTED', refundAmount: 0 }] })
    expect(t.items.map((i) => i.returnableQuantity)).toEqual([0, 0])

    // admin: approve → receive (restock) → refund
    const approved = await act(f.team.staff, rid, 'approve', { note: 'Courier will pick up on Monday' })
    expect(approved.status).toBe(200)
    expect(approved.body).toMatchObject({ status: 'APPROVED', suggestedRefund: 650_000_00, order: { number, status: 'DELIVERED', total: 650_500_00 } })
    const returnItems = (approved.body as ReturnDto).items
    const received = await act(f.team.staff, rid, 'receive', { items: returnItems.map((i) => ({ returnItemId: i.id, restock: true })) })
    expect(received.status).toBe(200)
    expect(received.body.status).toBe('RECEIVED')
    expect(await stockOf(db, v('U27-1'))).toBe(12)
    expect(await stockOf(db, v('LAT-1'))).toBe(20)
    const refunded = await act(f.team.owner, rid, 'refund', { amount: 650_000_00 })
    expect(refunded.status).toBe(200)
    expect(refunded.body).toMatchObject({ status: 'REFUNDED', refundAmount: 650_000_00, resolvedAt: expect.any(String), order: { status: 'RETURNED' } })

    // the order is RETURNED / REFUNDED with the steps on its timeline
    const d = (await owner().get(`/orders/${id}`)).body as OrderDetail
    expect(d).toMatchObject({ status: 'RETURNED', paymentStatus: 'REFUNDED', allowedNext: [], returns: [{ id: rid, status: 'REFUNDED', refundAmount: 650_000_00 }] })
    expect(d.items.map((i) => i.returnedQuantity)).toEqual([2, 1])
    // all goods back in stock and the money returned: only the kept delivery fee is left
    expect(d.profit).toBe(0)
    t = (await track(number)).body as TrackingView
    expect(t.events.map((e) => e.note ?? e.status)).toEqual([
      'Order placed',
      'CONFIRMED',
      'PACKED',
      'SHIPPED',
      'DELIVERED',
      'Return requested',
      'Return approved. Courier will pick up on Monday',
      'Return received',
      'Refund of Rs 650,000 issued',
      'All items returned and refunded',
    ])
    expect(t.status).toBe('RETURNED')

    // stock ledger: SALE out, RETURN back with the sale's unit cost
    const moves = await db.stockMovement.findMany({ where: { orderId: id }, orderBy: [{ type: 'asc' }, { quantity: 'asc' }] })
    expect(moves.map((m) => [m.type, m.quantity, m.returnId])).toEqual(
      expect.arrayContaining([
        ['SALE', -2, null],
        ['SALE', -1, null],
        ['RETURN', 2, rid],
        ['RETURN', 1, rid],
      ]),
    )
    expect(moves.find((m) => m.type === 'RETURN' && m.quantity === 2)!.unitCost).toBe(120_000_00)

    // customer: one order, totalSpent = total − refund
    const customer = await db.customer.findUniqueOrThrow({ where: { phone: PHONE } })
    const c = (await owner().get(`/customers/${customer.id}`)).body as CustomerDetail
    expect(c).toMatchObject({ orderCount: 1, totalSpent: 500_00, averageOrder: 500_00 })

    // one email per step, all with the tracking link
    const mails = outbox(app).filter((m) => m.to === 'hina.k@mail.com')
    expect(mails.map((m) => m.subject)).toEqual([
      `Order ${number} placed — thank you!`,
      `Order ${number} confirmed`,
      `Order ${number} has shipped`,
      `Order ${number} delivered`,
      `Return for order ${number} approved`,
      `We received your return for order ${number}`,
      `Refund sent for order ${number}`,
    ])
    for (const m of mails) {
      expect(m.text).toContain(`http://localhost:5188/track?number=${number}&phone=%2B923001234567`)
      expect(m.html).toContain(`http://localhost:5188/track?number=${number}&amp;phone=%2B923001234567`)
    }
    expect(mails[4].text).toContain('Courier will pick up on Monday')
    expect(mails[6].text).toContain('Rs 650,000')

    // audit rows for each admin step
    const audits = await db.auditLog.findMany({ where: { entity: 'ReturnRequest', entityId: rid }, orderBy: { createdAt: 'asc' } })
    expect(audits.map((a) => a.action)).toEqual(['return.approved', 'return.received', 'return.refunded'])
  })

  describe('POST /returns (shopper)', () => {
    it('answers the same 404 as tracking for a wrong phone or number', async () => {
      const o = await deliveredOrder(app, owner(), db, [{ variantId: v('U27-1'), quantity: 1 }])
      const { u27 } = await itemsOf(o.number)
      const wrongPhone = await ask(o.number, [{ orderItemId: u27, quantity: 1 }], '0300 7654321')
      const wrongNumber = await ask('NX-99999', [{ orderItemId: u27, quantity: 1 }])
      const tracked = await http().get('/track').query({ number: 'NX-99999', phone: PHONE })
      expect(wrongPhone.status).toBe(404)
      expect(wrongPhone.body).toEqual(wrongNumber.body)
      expect(wrongPhone.body).toEqual(tracked.body)
    })

    it('only takes returns on delivered orders, inside the window', async () => {
      const placed = await placeOrder(app, [{ variantId: v('U27-1'), quantity: 1 }])
      const id = await orderIdOf(db, placed.number)
      const { u27 } = await itemsOf(placed.number)
      await advance(owner(), id, 'CONFIRMED', 'PACKED', 'SHIPPED')
      const early = await ask(placed.number, [{ orderItemId: u27, quantity: 1 }])
      expect(early.status).toBe(409)
      expect(early.body.code).toBe('NOT_RETURNABLE')

      await advance(owner(), id, 'DELIVERED')
      await db.order.update({ where: { id }, data: { deliveredAt: new Date(Date.now() - 31 * 86_400_000) } })
      const late = await ask(placed.number, [{ orderItemId: u27, quantity: 1 }])
      expect(late.status).toBe(409)
      expect(late.body).toMatchObject({ code: 'NOT_RETURNABLE', message: expect.stringContaining('30 days') })
      expect(((await track(placed.number)).body as TrackingView).canRequestReturn).toBe(false)

      await db.order.update({ where: { id }, data: { deliveredAt: new Date(Date.now() - 29 * 86_400_000) } })
      expect((await ask(placed.number, [{ orderItemId: u27, quantity: 1 }])).status).toBe(201)
    })

    it('checks quantities, items of other orders, duplicates and open requests', async () => {
      const o = await deliveredOrder(app, owner(), db, [
        { variantId: v('U27-1'), quantity: 2 },
        { variantId: v('LAT-1'), quantity: 1 },
      ])
      const other = await deliveredOrder(app, owner(), db, [{ variantId: v('PA-1'), quantity: 1 }], { phone: '0311 1111111' })
      const { u27, lat } = await itemsOf(o.number)
      const otherItem = (await db.orderItem.findFirstOrThrow({ where: { orderId: other.id } })).id

      const tooMany = await ask(o.number, [
        { orderItemId: lat!, quantity: 1 },
        { orderItemId: u27, quantity: 3 },
      ])
      expect(tooMany.status).toBe(409)
      expect(tooMany.body).toMatchObject({ code: 'NOT_RETURNABLE', fields: { 'items.1.quantity': 'Only 2 can be returned' } })

      const foreign = await ask(o.number, [{ orderItemId: otherItem, quantity: 1 }])
      expect(foreign.status).toBe(400)
      expect(foreign.body.fields['items.0.orderItemId']).toBeDefined()

      const dupe = await ask(o.number, [
        { orderItemId: u27, quantity: 1 },
        { orderItemId: u27, quantity: 1 },
      ])
      expect(dupe.status).toBe(400)
      expect(dupe.body.fields['items.1.orderItemId']).toBeDefined()

      const first = await ask(o.number, [{ orderItemId: u27, quantity: 1 }])
      expect(first.status).toBe(201)
      const open = await ask(o.number, [{ orderItemId: u27, quantity: 1 }])
      expect(open.status).toBe(409)
      expect(open.body).toMatchObject({ code: 'RETURN_OPEN', fields: { 'items.0.orderItemId': expect.any(String) } })
      // a different item can still be returned on its own request
      expect((await ask(o.number, [{ orderItemId: lat!, quantity: 1 }])).status).toBe(201)

      // once rejected, the item is free again
      expect((await act(owner(), first.body.id, 'reject', { note: 'Seal is broken' })).body).toMatchObject({ status: 'REJECTED', resolvedAt: expect.any(String) })
      expect(outbox(app).at(-1)!.subject).toBe(`Return for order ${o.number} not accepted`)
      const t = (await track(o.number)).body as TrackingView
      expect(t.items.find((i) => i.id === u27)!.returnableQuantity).toBe(2)
      expect(t.items.find((i) => i.id === lat)!.returnableQuantity).toBe(0)
      expect((await ask(o.number, [{ orderItemId: u27, quantity: 2 }])).status).toBe(201)

      expect((await ask(o.number, [])).status).toBe(400)
      expect((await http().post('/returns').set(CSRF).send({ number: o.number, phone: PHONE, reason: 'bad', items: [{ orderItemId: u27, quantity: 1 }] })).status).toBe(400)
      expect((await http().post('/returns').send({ number: o.number, phone: PHONE, reason: REASON, items: [{ orderItemId: u27, quantity: 1 }] })).status).toBe(403)
    })

    it('lets only one of two parallel requests for the same item through', async () => {
      const o = await deliveredOrder(app, owner(), db, [{ variantId: v('U27-1'), quantity: 1 }])
      const { u27 } = await itemsOf(o.number)
      const results = await Promise.all([ask(o.number, [{ orderItemId: u27, quantity: 1 }]), ask(o.number, [{ orderItemId: u27, quantity: 1 }])])
      expect(results.map((r) => r.status).sort()).toEqual([201, 409])
      expect(await db.returnRequest.count()).toBe(1)
    })
  })

  describe('admin steps', () => {
    async function requested(qty = 1, lines = [{ variantId: v('U27-1'), quantity: 2 }]) {
      const o = await deliveredOrder(app, owner(), db, lines)
      // the order's first item (U27 unless the lines say otherwise)
      const u27 = ((await track(o.number)).body as TrackingView).items[0].id
      const res = await ask(o.number, [{ orderItemId: u27, quantity: qty }])
      expect(res.status).toBe(201)
      return { ...o, rid: res.body.id as string, u27 }
    }
    const receiveAll = async (rid: string, restock: boolean) => {
      const r = (await owner().get(`/returns/${rid}`)).body as ReturnDto
      return act(owner(), rid, 'receive', { items: r.items.map((i) => ({ returnItemId: i.id, restock })) })
    }

    it('a partial return and refund leaves the order DELIVERED and PAID; damaged items are not restocked', async () => {
      const o = await requested(1)
      expect((await act(owner(), o.rid, 'approve')).status).toBe(200)
      expect((await receiveAll(o.rid, false)).body.items[0].restock).toBe(false)
      expect(await stockOf(db, v('U27-1'))).toBe(10)
      expect(await db.stockMovement.count({ where: { type: 'RETURN' } })).toBe(0)
      const refund = await act(owner(), o.rid, 'refund', { amount: 150_000_00, note: 'Sent to your JazzCash' })
      expect(refund.status).toBe(200)
      const d = (await owner().get(`/orders/${o.id}`)).body as OrderDetail
      expect(d).toMatchObject({ status: 'DELIVERED', paymentStatus: 'PAID' })
      expect(d.items[0].returnedQuantity).toBe(1)
      // 300k − 240k cost − 150k refunded, the damaged unit is not back in stock
      expect(d.profit).toBe(300_000_00 - 240_000_00 - 150_000_00)
      const t = (await track(o.number)).body as TrackingView
      expect(t).toMatchObject({ status: 'DELIVERED', canRequestReturn: true })
      expect(t.items[0].returnableQuantity).toBe(1)
      expect(t.events.at(-1)!.note).toBe('Refund of Rs 150,000 issued. Sent to your JazzCash')
    })

    it('refuses a refund above what was paid minus earlier refunds (400 REFUND_TOO_HIGH)', async () => {
      const o = await requested(1)
      await act(owner(), o.rid, 'approve')
      await receiveAll(o.rid, true)
      expect((await act(owner(), o.rid, 'refund', { amount: 300_000_01 })).body).toMatchObject({ code: 'REFUND_TOO_HIGH', fields: { amount: expect.any(String) } })
      expect((await act(owner(), o.rid, 'refund', { amount: 200_000_00 })).status).toBe(200)

      const second = await ask(o.number, [{ orderItemId: o.u27, quantity: 1 }])
      await act(owner(), second.body.id, 'approve')
      await receiveAll(second.body.id, true)
      const tooHigh = await act(owner(), second.body.id, 'refund', { amount: 100_000_01 })
      expect(tooHigh.status).toBe(400)
      expect(tooHigh.body).toMatchObject({ code: 'REFUND_TOO_HIGH', message: 'At most Rs 100,000 can be refunded on this order' })
      expect((await owner().get(`/returns/${second.body.id}`)).body.suggestedRefund).toBe(100_000_00)
      expect((await act(owner(), second.body.id, 'refund', { amount: 100_000_00 })).status).toBe(200)
      expect(await db.order.findUniqueOrThrow({ where: { id: o.id } })).toMatchObject({ status: 'RETURNED', paymentStatus: 'REFUNDED' })
      expect((await act(owner(), second.body.id, 'refund', { amount: 0 })).status).toBe(400)
    })

    it('refuses any refund while the cash was never marked received', async () => {
      const placed = await placeOrder(app, [{ variantId: v('U27-1'), quantity: 1 }])
      const id = await orderIdOf(db, placed.number)
      await advance(owner(), id, ...TO_DELIVERED)
      const { u27 } = await itemsOf(placed.number)
      const rid = (await ask(placed.number, [{ orderItemId: u27, quantity: 1 }])).body.id
      await act(owner(), rid, 'approve')
      await receiveAll(rid, true)
      expect((await owner().get(`/returns/${rid}`)).body.suggestedRefund).toBe(0)
      const res = await act(owner(), rid, 'refund', { amount: 1_00 })
      expect(res.status).toBe(400)
      expect(res.body.code).toBe('REFUND_TOO_HIGH')
    })

    it('enforces the step order with 409 BAD_STATUS', async () => {
      const o = await requested(1)
      expect((await receiveAll(o.rid, true)).body.code).toBe('BAD_STATUS')
      expect((await act(owner(), o.rid, 'refund', { amount: 1_00 })).body.code).toBe('BAD_STATUS')
      expect((await act(owner(), o.rid, 'approve')).status).toBe(200)
      expect((await act(owner(), o.rid, 'approve')).body.code).toBe('BAD_STATUS')
      expect((await receiveAll(o.rid, true)).status).toBe(200)
      expect((await act(owner(), o.rid, 'reject')).body.code).toBe('BAD_STATUS')
      expect((await receiveAll(o.rid, true)).body.code).toBe('BAD_STATUS')
      expect(await stockOf(db, v('U27-1'))).toBe(11)
      expect((await act(owner(), 'nope', 'approve')).status).toBe(404)
      // APPROVED can still be rejected
      const other = await requested(1)
      await act(owner(), other.rid, 'approve')
      expect((await act(owner(), other.rid, 'reject', { note: 'Never sent back' })).body.status).toBe('REJECTED')
    })

    it('restocks exactly once when two admins receive at the same time', async () => {
      const o = await requested(2)
      await act(owner(), o.rid, 'approve')
      const r = (await owner().get(`/returns/${o.rid}`)).body as ReturnDto
      const body = { items: r.items.map((i) => ({ returnItemId: i.id, restock: true })) }
      const results = await Promise.all([act(f.team.owner, o.rid, 'receive', body), act(f.team.manager, o.rid, 'receive', body)])
      expect(results.map((x) => x.status).sort()).toEqual([200, 409])
      expect(await stockOf(db, v('U27-1'))).toBe(12)
      expect(await db.stockMovement.count({ where: { type: 'RETURN', returnId: o.rid } })).toBe(1)
    })

    it('refuses receive items that belong to another return', async () => {
      const a = await requested(1)
      const b = await requested(1, [{ variantId: v('LAT-1'), quantity: 1 }])
      await act(owner(), a.rid, 'approve')
      const foreign = (await owner().get(`/returns/${b.rid}`)).body.items[0].id
      const res = await act(owner(), a.rid, 'receive', { items: [{ returnItemId: foreign, restock: true }] })
      expect(res.status).toBe(400)
      expect(res.body.fields['items.0.returnItemId']).toBeDefined()
    })

    it('lets the accountant read returns but not act on them', async () => {
      const o = await requested(1)
      expect((await f.team.accountant.get('/returns')).status).toBe(200)
      expect((await f.team.accountant.get(`/returns/${o.rid}`)).status).toBe(200)
      expect((await act(f.team.accountant, o.rid, 'approve')).status).toBe(403)
      expect((await act(f.team.accountant, o.rid, 'reject')).status).toBe(403)
      expect((await http().get('/returns')).status).toBe(401)
      expect((await db.returnRequest.findUniqueOrThrow({ where: { id: o.rid } })).status).toBe('REQUESTED')
    })

    it('lists returns with status counts, search and the full DTO', async () => {
      const a = await requested(1)
      const b = await requested(2, [{ variantId: v('LAT-1'), quantity: 2 }])
      await act(owner(), b.rid, 'approve')
      const all = await f.team.staff.get('/returns')
      expect(all.status).toBe(200)
      expect(all.body).toMatchObject({ total: 2, counts: { REQUESTED: 1, APPROVED: 1, REJECTED: 0, RECEIVED: 0, REFUNDED: 0 } })
      expect(all.body.items[0]).toEqual<ReturnDto>({
        id: b.rid,
        status: 'APPROVED',
        reason: REASON,
        refundAmount: 0,
        createdAt: expect.any(String),
        resolvedAt: null,
        order: { id: b.id, number: b.number, total: 700_000_00, status: 'DELIVERED' },
        customer: { id: expect.any(String), name: 'Hina Khan', phone: PHONE },
        items: [{ id: expect.any(String), orderItemId: expect.any(String), productName: 'Latitude 7450', variantName: 'LAT-1', sku: 'LAT-1', quantity: 2, unitPrice: 350_000_00, restock: true }],
        suggestedRefund: 700_000_00,
      })
      const requestedOnly = await owner().get('/returns?status=REQUESTED')
      expect(requestedOnly.body.items.map((r: ReturnDto) => r.id)).toEqual([a.rid])
      expect(requestedOnly.body.counts.APPROVED).toBe(1)
      expect((await owner().get(`/returns?q=${a.number}`)).body.items.map((r: ReturnDto) => r.id)).toEqual([a.rid])
      expect((await owner().get('/returns?q=lat-1')).body.items.map((r: ReturnDto) => r.id)).toEqual([b.rid])
      expect((await owner().get('/returns?q=0300%201234567')).body.total).toBe(2)
      // orders list flags open returns
      const orders = (await owner().get('/orders?hasReturn=true')).body
      expect(orders.total).toBe(2)
      expect(orders.items.every((o: { hasOpenReturn: boolean }) => o.hasOpenReturn)).toBe(true)
    })
  })
})
