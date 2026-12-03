import type { INestApplication } from '@nestjs/common'
import request from 'supertest'
import type { DiscountCodeDto, DiscountState } from '../src/shared'
import type { PrismaService } from '../src/prisma/prisma.service'
import { CSRF, startApp } from './helpers'
import { advance, buildOrdersFixture, makePromo, orderIdOf, placeOrder } from './orders-fixture'
import type { StoreFixture } from './store-fixture'

type Page = { items: DiscountCodeDto[]; total: number; page: number; pageSize: number; counts: Record<DiscountState, number> }

const DAY = 86_400_000
const iso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString()

describe('Discount codes', () => {
  let app: INestApplication
  let db: PrismaService
  let f: StoreFixture
  const owner = () => f.team.owner
  const manager = () => f.team.manager
  const http = () => request(app.getHttpServer())

  beforeAll(async () => {
    ;({ app, db } = await startApp())
  })
  beforeEach(async () => {
    f = await buildOrdersFixture(app, db)
    await db.auditLog.deleteMany()
  })
  afterAll(async () => {
    await app.close()
  })

  const body = (extra: Record<string, unknown> = {}) => ({ code: 'night10', type: 'PERCENT', value: 10, ...extra })

  /** One code in every state (plus a second active one) straight in the database */
  async function everyState() {
    await makePromo(db, { code: 'LIVE', type: 'PERCENT', value: 5 })
    await makePromo(db, { code: 'LIVE-WINDOW', type: 'FIXED', value: 1_000_00, startsAt: new Date(Date.now() - DAY), endsAt: new Date(Date.now() + DAY), maxUses: 10, usedCount: 9 })
    await makePromo(db, { code: 'SOON', type: 'FIXED', value: 100, startsAt: new Date(Date.now() + DAY) })
    await makePromo(db, { code: 'OLD', type: 'FIXED', value: 100, endsAt: new Date(Date.now() - 1000) })
    await makePromo(db, { code: 'GONE', type: 'FIXED', value: 100, maxUses: 3, usedCount: 3, endsAt: new Date(Date.now() - 1000) })
    await makePromo(db, { code: 'OFF', type: 'PERCENT', value: 50, active: false, maxUses: 1, usedCount: 1 })
  }

  describe('POST /discounts', () => {
    it('creates a code (upper-cased, defaults filled in) and writes an audit row', async () => {
      const res = await manager().post('/discounts').set(CSRF).send(body())
      expect(res.status).toBe(201)
      expect(res.body).toEqual<DiscountCodeDto>({
        id: expect.any(String),
        code: 'NIGHT10',
        type: 'PERCENT',
        value: 10,
        minSubtotal: 0,
        maxUses: null,
        usedCount: 0,
        startsAt: null,
        endsAt: null,
        active: true,
        state: 'active',
        totalDiscounted: 0,
        orderCount: 0,
        createdAt: expect.any(String),
      })
      expect(await db.auditLog.findFirst({ where: { action: 'discount.create', entityId: res.body.id } })).toMatchObject({ userId: f.team.ids.manager })
    })

    it('works out the state from dates on create', async () => {
      const later = await owner().post('/discounts').set(CSRF).send(body({ code: 'LATER', startsAt: iso(DAY), endsAt: iso(2 * DAY) }))
      expect(later.body).toMatchObject({ state: 'scheduled', startsAt: expect.any(String) })
      const paused = await owner().post('/discounts').set(CSRF).send(body({ code: 'PAUSED', active: false }))
      expect(paused.body.state).toBe('inactive')
    })

    it('refuses a code that exists, in any case (409 CODE_TAKEN on fields.code)', async () => {
      await makePromo(db, { code: 'NIGHT10', type: 'FIXED', value: 100 })
      const res = await owner().post('/discounts').set(CSRF).send(body({ code: 'Night10' }))
      expect(res.status).toBe(409)
      expect(res.body).toMatchObject({ code: 'CODE_TAKEN', fields: { code: expect.any(String) } })
    })

    it('validates: percent over 100, odd characters, end before start, zero value', async () => {
      const pct = await owner().post('/discounts').set(CSRF).send(body({ value: 101 }))
      expect(pct.status).toBe(400)
      expect(pct.body.fields).toHaveProperty('value')
      expect((await owner().post('/discounts').set(CSRF).send(body({ code: 'HAS SPACE' }))).body.fields).toHaveProperty('code')
      expect((await owner().post('/discounts').set(CSRF).send(body({ code: 'AB' }))).status).toBe(400)
      const dates = await owner().post('/discounts').set(CSRF).send(body({ startsAt: iso(DAY), endsAt: iso(0) }))
      expect(dates.body.fields).toHaveProperty('endsAt')
      expect((await owner().post('/discounts').set(CSRF).send(body({ type: 'FIXED', value: 0 }))).status).toBe(400)
      expect((await owner().post('/discounts').set(CSRF).send(body({ maxUses: 0 }))).status).toBe(400)
      expect(await db.discountCode.count()).toBe(0)
    })
  })

  describe('GET /discounts', () => {
    it('answers state and per-state counts, filters by state', async () => {
      await everyState()
      const all = (await owner().get('/discounts')).body as Page
      expect(all.total).toBe(6)
      expect(all.counts).toEqual({ active: 2, scheduled: 1, expired: 1, used_up: 1, inactive: 1 })
      const stateOf = Object.fromEntries(all.items.map((d) => [d.code, d.state]))
      expect(stateOf).toEqual({ LIVE: 'active', 'LIVE-WINDOW': 'active', SOON: 'scheduled', OLD: 'expired', GONE: 'used_up', OFF: 'inactive' })

      for (const [state, codes] of [
        ['active', ['LIVE', 'LIVE-WINDOW']],
        ['scheduled', ['SOON']],
        ['expired', ['OLD']],
        ['used_up', ['GONE']],
        ['inactive', ['OFF']],
      ] as const) {
        const page = (await owner().get('/discounts').query({ state, sort: 'code:asc' })).body as Page
        expect(page.items.map((d) => d.code)).toEqual(codes)
        expect(page.total).toBe(codes.length)
        // counts ignore the state filter (they label the tabs)
        expect(page.counts.active).toBe(2)
      }
    })

    it('searches the code (counts follow the search), sorts and pages', async () => {
      await everyState()
      const live = (await owner().get('/discounts').query({ q: 'live' })).body as Page
      expect(live.items.map((d) => d.code).sort()).toEqual(['LIVE', 'LIVE-WINDOW'])
      expect(live.counts).toEqual({ active: 2, scheduled: 0, expired: 0, used_up: 0, inactive: 0 })

      const byCode = (await owner().get('/discounts').query({ sort: 'code:asc', pageSize: 2, page: 2 })).body as Page
      expect(byCode).toMatchObject({ total: 6, page: 2, pageSize: 2 })
      expect(byCode.items.map((d) => d.code)).toEqual(['LIVE-WINDOW', 'OFF'])
      const used = (await owner().get('/discounts').query({ sort: 'usedCount:desc' })).body as Page
      expect(used.items[0].code).toBe('LIVE-WINDOW')
      // endsAt sorts codes without an end last
      const ends = (await owner().get('/discounts').query({ sort: 'endsAt:asc' })).body as Page
      expect(ends.items.slice(0, 3).map((d) => d.code).sort()).toEqual(['GONE', 'LIVE-WINDOW', 'OLD'])
      expect(ends.items.slice(3).every((d) => d.endsAt === null)).toBe(true)
      expect((await owner().get('/discounts').query({ state: 'paused' })).status).toBe(400)
    })

    it('reports discount given and orders over non-cancelled orders only', async () => {
      await makePromo(db, { code: 'SAVE', type: 'FIXED', value: 10_000_00 })
      const v = f.variants['U27-1']
      await placeOrder(app, [{ variantId: v, quantity: 1 }], { promoCode: 'SAVE' })
      await placeOrder(app, [{ variantId: v, quantity: 2 }], { promoCode: 'SAVE' })
      const cancelled = await placeOrder(app, [{ variantId: v, quantity: 1 }], { promoCode: 'SAVE' })
      await advance(owner(), await orderIdOf(db, cancelled.number), 'CANCELLED')

      const page = (await owner().get('/discounts')).body as Page
      // the cancel gave the use back
      expect(page.items[0]).toMatchObject({ code: 'SAVE', usedCount: 2, totalDiscounted: 20_000_00, orderCount: 2 })
      const one = await owner().get(`/discounts/${page.items[0].id}`)
      expect(one.body).toMatchObject({ code: 'SAVE', totalDiscounted: 20_000_00, orderCount: 2, state: 'active' })
    })

    it('answers 404 for an unknown id', async () => {
      expect((await owner().get('/discounts/nope')).status).toBe(404)
    })
  })

  describe('PATCH /discounts/:id', () => {
    it('replaces every field of an unused code, including the code and type', async () => {
      const d = await makePromo(db, { code: 'OLDNAME', type: 'FIXED', value: 100, maxUses: 5 })
      const res = await manager().patch(`/discounts/${d.id}`).set(CSRF).send(body({ code: 'newname', endsAt: iso(-1000) }))
      expect(res.status).toBe(200)
      // maxUses back to its default (null): a PATCH is a full replace
      expect(res.body).toMatchObject({ code: 'NEWNAME', type: 'PERCENT', value: 10, maxUses: null, state: 'expired' })
      const log = await db.auditLog.findFirstOrThrow({ where: { action: 'discount.update', entityId: d.id } })
      expect(log.data).toMatchObject({ code: 'NEWNAME', previousCode: 'OLDNAME' })
    })

    it('locks code and type once the code was used (409 CODE_LOCKED) but allows everything else', async () => {
      const d = await makePromo(db, { code: 'USED', type: 'PERCENT', value: 10, usedCount: 1 })
      const rename = await owner().patch(`/discounts/${d.id}`).set(CSRF).send(body({ code: 'USED2' }))
      expect(rename.status).toBe(409)
      expect(rename.body).toMatchObject({ code: 'CODE_LOCKED', fields: { code: expect.any(String) } })
      const retype = await owner().patch(`/discounts/${d.id}`).set(CSRF).send({ code: 'USED', type: 'FIXED', value: 100 })
      expect(retype.body.code).toBe('CODE_LOCKED')
      const ok = await owner().patch(`/discounts/${d.id}`).set(CSRF).send({ code: 'used', type: 'PERCENT', value: 15, active: false, maxUses: 1 })
      expect(ok.status).toBe(200)
      expect(ok.body).toMatchObject({ code: 'USED', value: 15, active: false, state: 'inactive', usedCount: 1 })
    })

    it('answers CODE_TAKEN when renaming onto another code, 404 for an unknown id, 400 for a bad body', async () => {
      await makePromo(db, { code: 'TAKEN', type: 'FIXED', value: 100 })
      const d = await makePromo(db, { code: 'MINE', type: 'FIXED', value: 100 })
      const res = await owner().patch(`/discounts/${d.id}`).set(CSRF).send(body({ code: 'taken' }))
      expect(res.status).toBe(409)
      expect(res.body.code).toBe('CODE_TAKEN')
      expect((await owner().patch('/discounts/nope').set(CSRF).send(body())).status).toBe(404)
      expect((await owner().patch(`/discounts/${d.id}`).set(CSRF).send({ value: 5 })).status).toBe(400)
    })
  })

  describe('DELETE /discounts/:id', () => {
    it('deletes an unused code (204, audited) and refuses one an order used, even a cancelled one (409 IN_USE)', async () => {
      const unused = await makePromo(db, { code: 'UNUSED', type: 'FIXED', value: 100 })
      expect((await owner().delete(`/discounts/${unused.id}`).set(CSRF)).status).toBe(204)
      expect(await db.auditLog.findFirst({ where: { action: 'discount.delete', entityId: unused.id } })).toMatchObject({ data: { code: 'UNUSED' } })

      const used = await makePromo(db, { code: 'USED', type: 'FIXED', value: 100 })
      const placed = await placeOrder(app, [{ variantId: f.variants['U27-1'], quantity: 1 }], { promoCode: 'USED' })
      await advance(owner(), await orderIdOf(db, placed.number), 'CANCELLED')
      expect((await db.discountCode.findUniqueOrThrow({ where: { id: used.id } })).usedCount).toBe(0)
      const res = await owner().delete(`/discounts/${used.id}`).set(CSRF)
      expect(res.status).toBe(409)
      expect(res.body.code).toBe('IN_USE')
      expect(await db.discountCode.count({ where: { id: used.id } })).toBe(1)
      expect((await owner().delete('/discounts/nope').set(CSRF)).status).toBe(404)
    })
  })

  it('lets OWNER and MANAGER in (discounts.edit); ACCOUNTANT and STAFF get 403; signed-out 401', async () => {
    const d = await makePromo(db, { code: 'CODE', type: 'FIXED', value: 100 })
    for (const role of ['owner', 'manager'] as const) expect((await f.team[role].get('/discounts')).status).toBe(200)
    for (const role of ['accountant', 'staff'] as const) {
      const a = f.team[role]
      expect((await a.get('/discounts')).status).toBe(403)
      expect((await a.get(`/discounts/${d.id}`)).status).toBe(403)
      expect((await a.post('/discounts').set(CSRF).send(body())).status).toBe(403)
      expect((await a.patch(`/discounts/${d.id}`).set(CSRF).send(body())).status).toBe(403)
      expect((await a.delete(`/discounts/${d.id}`).set(CSRF)).status).toBe(403)
    }
    expect((await http().get('/discounts')).status).toBe(401)
    expect((await owner().post('/discounts').send(body())).status).toBe(403)
    expect(await db.discountCode.count()).toBe(1)
  })
})
