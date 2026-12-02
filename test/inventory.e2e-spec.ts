import type { INestApplication } from '@nestjs/common'
import request from 'supertest'
import type { PrismaService } from '../src/prisma/prisma.service'
import { StockService } from '../src/inventory/stock.service'
import { CSRF, createProduct, makeCatalog, makeTeam, productBody, resetCatalog, resetDb, startApp } from './helpers'
import type { CatalogFixture, Team } from './helpers'

describe('inventory', () => {
  let app: INestApplication
  let db: PrismaService
  let team: Team
  let c: CatalogFixture
  let variantId: string
  let productId: string
  const http = () => request(app.getHttpServer())
  const adjust = (agent: Team['owner'], body: Record<string, unknown>) => agent.post('/inventory/adjust').set(CSRF).send(body)

  beforeAll(async () => {
    ;({ app, db } = await startApp())
    await resetDb(db)
    await resetCatalog(db)
    team = await makeTeam(app, db)
    c = await makeCatalog(db)
    const p = await createProduct(
      team.owner,
      productBody(c, {
        name: 'Stock Book',
        images: [{ url: 'https://img/p.png' }],
        variants: [{ sku: 'STK-1', name: 'Silver', options: {}, price: 1000, costPrice: 700, lowStockAt: 2 }],
      }),
    )
    productId = p.id
    variantId = p.variants[0].id
  })
  afterAll(async () => {
    await app.close()
  })

  describe('POST /inventory/adjust', () => {
    it('adds stock: 201 InventoryRow, ADJUSTMENT movement with user and note, audit row', async () => {
      const res = await adjust(team.manager, { variantId, quantity: 10, note: 'Opening count' })
      expect(res.status).toBe(201)
      expect(res.body).toEqual({
        variantId,
        sku: 'STK-1',
        variantName: 'Silver',
        productId,
        productName: 'Stock Book',
        category: 'Laptops',
        image: 'https://img/p.png',
        stock: 10,
        lowStockAt: 2,
        lowStock: false,
        updatedAt: expect.any(String),
      })
      const m = await db.stockMovement.findFirstOrThrow({ where: { variantId }, orderBy: { createdAt: 'desc' } })
      expect(m).toMatchObject({ type: 'ADJUSTMENT', quantity: 10, note: 'Opening count', userId: team.ids.manager })
      expect(await db.auditLog.count({ where: { action: 'stock.adjust', entityId: variantId } })).toBe(1)
    })

    it('removes stock and shows costPrice only to costs.view roles', async () => {
      const res = await adjust(team.owner, { variantId, quantity: -3, note: 'Damaged in transit' })
      expect(res.status).toBe(201)
      expect(res.body).toMatchObject({ stock: 7, costPrice: 700 })
    })

    it('409 NEGATIVE_STOCK (fields.quantity) when the result would go below zero; nothing is written', async () => {
      const before = await db.stockMovement.count({ where: { variantId } })
      const res = await adjust(team.owner, { variantId, quantity: -8, note: 'Too many' })
      expect(res.status).toBe(409)
      expect(res.body).toMatchObject({ code: 'NEGATIVE_STOCK', fields: { quantity: expect.stringContaining('7') } })
      expect((await db.variant.findUniqueOrThrow({ where: { id: variantId } })).stock).toBe(7)
      expect(await db.stockMovement.count({ where: { variantId } })).toBe(before)
    })

    it('can take stock to exactly zero', async () => {
      const p = await createProduct(team.owner, productBody(c, { variants: [{ sku: 'ZERO-1', name: 'Z', options: {}, price: 100 }] }))
      await adjust(team.owner, { variantId: p.variants[0].id, quantity: 4, note: 'Count' })
      const res = await adjust(team.owner, { variantId: p.variants[0].id, quantity: -4, note: 'Sold offline' })
      expect(res.status).toBe(201)
      expect(res.body).toMatchObject({ stock: 0, lowStock: true })
    })

    it('rejects zero, fractions, out-of-range quantities and short/long notes (VALIDATION); unknown variant → 404', async () => {
      const cases: [Record<string, unknown>, string][] = [
        [{ variantId, quantity: 0, note: 'Nothing' }, 'quantity'],
        [{ variantId, quantity: 1.5, note: 'Half' }, 'quantity'],
        [{ variantId, quantity: 10_001, note: 'Way too many' }, 'quantity'],
        [{ variantId, quantity: '5', note: 'String qty' }, 'quantity'],
        [{ variantId, quantity: 1, note: 'ab' }, 'note'],
        [{ variantId, quantity: 1, note: 'n'.repeat(301) }, 'note'],
        [{ quantity: 1, note: 'No variant' }, 'variantId'],
      ]
      for (const [body, field] of cases) {
        const res = await adjust(team.owner, body)
        expect([res.status, res.body.code]).toEqual([400, 'VALIDATION'])
        expect(res.body.fields).toHaveProperty([field])
      }
      const missing = await adjust(team.owner, { variantId: 'missing', quantity: 1, note: 'Ghost' })
      expect(missing.status).toBe(404)
    })

    it('concurrent removals never take stock below zero', async () => {
      const p = await createProduct(team.owner, productBody(c, { variants: [{ sku: 'RACE-1', name: 'R', options: {}, price: 100 }] }))
      const id = p.variants[0].id
      await adjust(team.owner, { variantId: id, quantity: 5, note: 'Count' })
      const results = await Promise.all(Array.from({ length: 12 }, () => adjust(team.owner, { variantId: id, quantity: -1, note: 'Race removal' })))
      const statuses = results.map((r) => r.status)
      expect(statuses.filter((s) => s === 201)).toHaveLength(5)
      expect(statuses.filter((s) => s === 409)).toHaveLength(7)
      const v = await db.variant.findUniqueOrThrow({ where: { id } })
      expect(v.stock).toBe(0)
      const sum = await db.stockMovement.aggregate({ where: { variantId: id }, _sum: { quantity: true } })
      expect(sum._sum.quantity).toBe(0)
    })

    it('StockService.move used directly in parallel transactions (as orders will) also stops at zero', async () => {
      const p = await createProduct(team.owner, productBody(c, { variants: [{ sku: 'RACE-2', name: 'R', options: {}, price: 100 }] }))
      const id = p.variants[0].id
      await adjust(team.owner, { variantId: id, quantity: 3, note: 'Count' })
      const stock = app.get(StockService)
      const outcomes = await Promise.allSettled(
        Array.from({ length: 8 }, () =>
          db.$transaction((tx) => stock.move(tx, { variantId: id, type: 'SALE', quantity: -1, refs: {} })),
        ),
      )
      expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(3)
      expect((await db.variant.findUniqueOrThrow({ where: { id } })).stock).toBe(0)
    })

    it('ACCOUNTANT and STAFF cannot adjust (403); signed-out 401; missing CSRF 403', async () => {
      for (const agent of [team.accountant, team.staff]) {
        const res = await adjust(agent, { variantId, quantity: 1, note: 'Should fail' })
        expect(res.status).toBe(403)
        expect(res.body.code).toBe('FORBIDDEN')
      }
      expect((await http().post('/inventory/adjust').set(CSRF).send({ variantId, quantity: 1, note: 'anon' })).status).toBe(401)
      const noCsrf = await team.owner.post('/inventory/adjust').send({ variantId, quantity: 1, note: 'No header' })
      expect(noCsrf.status).toBe(403)
      expect(noCsrf.body.code).toBe('CSRF')
    })
  })

  describe('GET /inventory/:variantId/movements', () => {
    it('newest first with the running balance after each movement; who did it; unitCost only for costs.view', async () => {
      const res = await team.owner.get(`/inventory/${variantId}/movements`)
      expect(res.status).toBe(200)
      expect(res.body).toMatchObject({ total: 2, page: 1, pageSize: 50 })
      expect(res.body.items.map((m: { quantity: number; balance: number }) => [m.quantity, m.balance])).toEqual([
        [-3, 7],
        [10, 10],
      ])
      expect(res.body.items[0]).toEqual({
        id: expect.any(String),
        type: 'ADJUSTMENT',
        quantity: -3,
        unitCost: null,
        note: 'Damaged in transit',
        reference: null,
        by: { id: team.ids.owner, name: 'Owner User' },
        createdAt: expect.any(String),
        balance: 7,
      })
      const staff = await team.staff.get(`/inventory/${variantId}/movements`)
      expect(staff.status).toBe(200)
      expect(staff.body.items[0]).not.toHaveProperty('unitCost')
    })

    it('balances stay right across pages', async () => {
      for (const q of [1, 2, 3]) await adjust(team.owner, { variantId, quantity: q, note: `Add ${q}` })
      // Ledger oldest→newest: +10, -3, +1, +2, +3 → stock 13
      const p1 = await team.owner.get(`/inventory/${variantId}/movements?pageSize=2&page=1`)
      const p2 = await team.owner.get(`/inventory/${variantId}/movements?pageSize=2&page=2`)
      const p3 = await team.owner.get(`/inventory/${variantId}/movements?pageSize=2&page=3`)
      expect(p1.body.total).toBe(5)
      const all = [...p1.body.items, ...p2.body.items, ...p3.body.items].map((m: { quantity: number; balance: number }) => [m.quantity, m.balance])
      expect(all).toEqual([
        [3, 13],
        [2, 10],
        [1, 8],
        [-3, 7],
        [10, 10],
      ])
    })

    it('404 for an unknown variant; VALIDATION for a bad page size', async () => {
      expect((await team.owner.get('/inventory/missing/movements')).status).toBe(404)
      expect((await team.owner.get(`/inventory/${variantId}/movements?pageSize=0`)).status).toBe(400)
    })
  })

  describe('GET /inventory', () => {
    beforeAll(async () => {
      const mon = await createProduct(
        team.owner,
        productBody(c, { name: 'Wide Monitor', brandId: c.dell, subcategoryId: c.monitorSub, variants: [{ sku: 'MON-1', name: '27in', options: {}, price: 100, lowStockAt: 5 }] }),
      )
      await adjust(team.owner, { variantId: mon.variants[0].id, quantity: 9, note: 'Count' })
      const gone = await createProduct(team.owner, productBody(c, { name: 'Gone Product', variants: [{ sku: 'GONE-1', name: 'G', options: {}, price: 100 }] }))
      await team.owner.delete(`/products/${gone.id}`).set(CSRF)
    })

    it('one row per variant, archived products excluded, costPrice for OWNER/ACCOUNTANT only', async () => {
      const res = await team.accountant.get('/inventory?pageSize=100')
      expect(res.status).toBe(200)
      const skus = res.body.items.map((r: { sku: string }) => r.sku)
      expect(skus).toEqual(expect.arrayContaining(['STK-1', 'ZERO-1', 'RACE-1', 'RACE-2', 'MON-1']))
      expect(skus).not.toContain('GONE-1')
      expect(res.body.total).toBe(skus.length)
      expect(res.body.items.find((r: { sku: string }) => r.sku === 'STK-1')).toMatchObject({ stock: 13, costPrice: 700 })
      for (const agent of [team.manager, team.staff]) {
        const r = await agent.get('/inventory')
        expect(r.body.items[0]).not.toHaveProperty('costPrice')
      }
    })

    it('q searches SKU, product name and brand; filters by category and lowStock; sorts and paginates', async () => {
      const skus = async (qs: string) => (await team.staff.get(`/inventory?${qs}`)).body.items.map((r: { sku: string }) => r.sku)
      expect(await skus('q=stk-1')).toEqual(['STK-1'])
      expect(await skus('q=wide')).toEqual(['MON-1'])
      expect(await skus('q=dell')).toEqual(['MON-1'])
      expect(await skus(`categoryId=${c.monitors}`)).toEqual(['MON-1'])
      expect(await skus('lowStock=true&sort=sku:asc')).toEqual(['RACE-1', 'RACE-2', 'ZERO-1'])
      expect(await skus('lowStock=false&sort=stock:desc')).toEqual(['STK-1', 'MON-1'])
      const page = await team.staff.get('/inventory?sort=sku:asc&pageSize=2&page=2')
      expect(page.body).toMatchObject({ page: 2, pageSize: 2, total: 5 })
      expect(page.body.items.map((r: { sku: string }) => r.sku)).toEqual(['RACE-2', 'STK-1'])
    })

    it('is readable by every role, 401 signed out', async () => {
      for (const agent of [team.owner, team.manager, team.accountant, team.staff]) expect((await agent.get('/inventory')).status).toBe(200)
      expect((await http().get('/inventory')).status).toBe(401)
    })
  })
})
