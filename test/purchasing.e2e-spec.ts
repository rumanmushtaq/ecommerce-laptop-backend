import type { INestApplication } from '@nestjs/common'
import request from 'supertest'
import type { PrismaService } from '../src/prisma/prisma.service'
import { CSRF, createProduct, makeCatalog, makeTeam, productBody, resetCatalog, resetDb, startApp } from './helpers'
import type { CatalogFixture, Team } from './helpers'

describe('suppliers and purchase orders', () => {
  let app: INestApplication
  let db: PrismaService
  let team: Team
  let c: CatalogFixture
  let supplierId: string
  let v1: string
  let v2: string
  const http = () => request(app.getHttpServer())

  beforeAll(async () => {
    ;({ app, db } = await startApp())
    await resetDb(db)
    await resetCatalog(db)
    team = await makeTeam(app, db)
    c = await makeCatalog(db)
    const p = await createProduct(
      team.owner,
      productBody(c, {
        name: 'Buyable Book',
        variants: [
          { sku: 'BUY-1', name: 'One', options: {}, price: 2000, costPrice: 1000 },
          { sku: 'BUY-2', name: 'Two', options: {}, price: 3000, costPrice: 0 },
        ],
      }),
    )
    ;[v1, v2] = p.variants.map((v) => v.id)
    // 10 units on hand at cost 1000 for BUY-1
    await team.owner.post('/inventory/adjust').set(CSRF).send({ variantId: v1, quantity: 10, note: 'Opening count' })
  })
  afterAll(async () => {
    await app.close()
  })

  describe('suppliers', () => {
    it('creates (blank optional fields → null, email lower-cased) and audits', async () => {
      const res = await team.accountant
        .post('/suppliers')
        .set(CSRF)
        .send({ name: ' Hafeez Centre Traders ', contactName: 'Imran', phone: '0300 1112223', email: 'Sales@Hafeez.PK', address: '', notes: '' })
      expect(res.status).toBe(201)
      expect(res.body).toEqual({
        id: expect.any(String),
        name: 'Hafeez Centre Traders',
        contactName: 'Imran',
        phone: '0300 1112223',
        email: 'sales@hafeez.pk',
        address: null,
        notes: null,
        purchaseCount: 0,
        createdAt: expect.any(String),
      })
      supplierId = res.body.id
      expect(await db.auditLog.count({ where: { action: 'supplier.create', entityId: supplierId } })).toBe(1)
    })

    it('rejects a bad email, short name and overlong notes (VALIDATION)', async () => {
      for (const [body, field] of [
        [{ name: 'Okay Name', email: 'not-an-email' }, 'email'],
        [{ name: 'X' }, 'name'],
        [{ name: 'Okay Name', notes: 'n'.repeat(1001) }, 'notes'],
      ] as const) {
        const res = await team.owner.post('/suppliers').set(CSRF).send(body)
        expect(res.status).toBe(400)
        expect(res.body.fields).toHaveProperty([field])
      }
    })

    it('PATCH changes and clears fields; 404 unknown', async () => {
      const res = await team.owner.patch(`/suppliers/${supplierId}`).set(CSRF).send({ phone: '', address: 'Hall Road, Lahore' })
      expect(res.status).toBe(200)
      expect(res.body).toMatchObject({ name: 'Hafeez Centre Traders', phone: null, address: 'Hall Road, Lahore', contactName: 'Imran' })
      expect((await team.owner.patch('/suppliers/missing').set(CSRF).send({ name: 'Nobody' })).status).toBe(404)
    })

    it('lists with search, sort and pagination', async () => {
      await team.owner.post('/suppliers').set(CSRF).send({ name: 'Zeta Imports', contactName: 'Sana' })
      await team.owner.post('/suppliers').set(CSRF).send({ name: 'Alpha Wholesale' })
      const all = await team.owner.get('/suppliers?sort=name:asc')
      expect(all.body).toMatchObject({ total: 3, page: 1, pageSize: 50 })
      expect(all.body.items.map((s: { name: string }) => s.name)).toEqual(['Alpha Wholesale', 'Hafeez Centre Traders', 'Zeta Imports'])
      expect((await team.owner.get('/suppliers?q=SANA')).body.items.map((s: { name: string }) => s.name)).toEqual(['Zeta Imports'])
      const page = await team.owner.get('/suppliers?sort=name:desc&pageSize=1&page=2')
      expect(page.body.items.map((s: { name: string }) => s.name)).toEqual(['Hafeez Centre Traders'])
    })

    it('STAFF cannot see or manage suppliers (403); MANAGER and ACCOUNTANT can', async () => {
      expect((await team.staff.get('/suppliers')).status).toBe(403)
      expect((await team.staff.post('/suppliers').set(CSRF).send({ name: 'Staff Supplier' })).status).toBe(403)
      expect((await team.manager.get('/suppliers')).status).toBe(200)
      expect((await http().get('/suppliers')).status).toBe(401)
    })
  })

  describe('purchase orders', () => {
    let poId: string

    it('creates a DRAFT numbered PO-00001 with totals and unit costs (shown to MANAGER too)', async () => {
      const res = await team.manager
        .post('/purchase-orders')
        .set(CSRF)
        .send({ supplierId, notes: 'First order', items: [{ variantId: v1, quantity: 10, unitCost: 2000 }, { variantId: v2, quantity: 4, unitCost: 2500 }] })
      expect(res.status).toBe(201)
      expect(res.body).toMatchObject({
        number: 'PO-00001',
        status: 'DRAFT',
        supplier: { id: supplierId, name: 'Hafeez Centre Traders' },
        notes: 'First order',
        total: 10 * 2000 + 4 * 2500,
        itemCount: 2,
        unitCount: 14,
        orderedAt: null,
        receivedAt: null,
      })
      expect(res.body.items).toEqual(
        expect.arrayContaining([
          { id: expect.any(String), variantId: v1, sku: 'BUY-1', productName: 'Buyable Book', variantName: 'One', quantity: 10, unitCost: 2000 },
        ]),
      )
      poId = res.body.id
      const second = await team.manager.post('/purchase-orders').set(CSRF).send({ supplierId, items: [{ variantId: v2, quantity: 1, unitCost: 100 }] })
      expect(second.body.number).toBe('PO-00002')
      expect(await db.auditLog.count({ where: { action: 'purchase.create', entityId: poId } })).toBe(1)
    })

    it('VALIDATION for unknown supplier/variant, repeated variants, zero quantity and too many items', async () => {
      const bad = await team.owner
        .post('/purchase-orders')
        .set(CSRF)
        .send({ supplierId: 'nope', items: [{ variantId: 'ghost', quantity: 1, unitCost: 1 }] })
      expect(bad.status).toBe(400)
      expect(Object.keys(bad.body.fields).sort()).toEqual(['items.0.variantId', 'supplierId'])
      const dup = await team.owner
        .post('/purchase-orders')
        .set(CSRF)
        .send({ supplierId, items: [{ variantId: v1, quantity: 1, unitCost: 1 }, { variantId: v1, quantity: 2, unitCost: 1 }] })
      expect(dup.status).toBe(400)
      expect(dup.body.fields).toHaveProperty('items')
      const zero = await team.owner.post('/purchase-orders').set(CSRF).send({ supplierId, items: [{ variantId: v1, quantity: 0, unitCost: 1 }] })
      expect(zero.body.fields).toHaveProperty(['items.0.quantity'])
      const many = await team.owner
        .post('/purchase-orders')
        .set(CSRF)
        .send({ supplierId, items: Array.from({ length: 201 }, (_, i) => ({ variantId: `v${i}`, quantity: 1, unitCost: 1 })) })
      expect(many.status).toBe(400)
    })

    it('a DRAFT can be edited (items replaced, total recomputed)', async () => {
      const res = await team.owner
        .patch(`/purchase-orders/${poId}`)
        .set(CSRF)
        .send({ supplierId, notes: '', items: [{ variantId: v1, quantity: 10, unitCost: 2000 }, { variantId: v2, quantity: 5, unitCost: 2400 }] })
      expect(res.status).toBe(200)
      expect(res.body).toMatchObject({ total: 20000 + 12000, unitCount: 15, notes: null, status: 'DRAFT' })
    })

    it('order: DRAFT → ORDERED with orderedAt; ordering again → 409 BAD_STATUS; editing now → 409 NOT_DRAFT', async () => {
      const res = await team.owner.post(`/purchase-orders/${poId}/order`).set(CSRF)
      expect(res.status).toBe(200)
      expect(res.body.status).toBe('ORDERED')
      expect(res.body.orderedAt).toEqual(expect.any(String))
      const again = await team.owner.post(`/purchase-orders/${poId}/order`).set(CSRF)
      expect(again.status).toBe(409)
      expect(again.body.code).toBe('BAD_STATUS')
      const edit = await team.owner.patch(`/purchase-orders/${poId}`).set(CSRF).send({ supplierId, items: [{ variantId: v1, quantity: 1, unitCost: 1 }] })
      expect(edit.status).toBe(409)
      expect(edit.body.code).toBe('NOT_DRAFT')
    })

    it('ACCOUNTANT (no inventory.adjust) receives: stock up, PURCHASE movements, weighted-average cost', async () => {
      const res = await team.accountant.post(`/purchase-orders/${poId}/receive`).set(CSRF)
      expect(res.status).toBe(200)
      expect(res.body.status).toBe('RECEIVED')
      expect(res.body.receivedAt).toEqual(expect.any(String))

      const one = await db.variant.findUniqueOrThrow({ where: { id: v1 } })
      const two = await db.variant.findUniqueOrThrow({ where: { id: v2 } })
      // BUY-1: (10 × 1000 + 10 × 2000) / 20 = 1500; BUY-2 had no stock: 2400
      expect(one).toMatchObject({ stock: 20, costPrice: 1500 })
      expect(two).toMatchObject({ stock: 5, costPrice: 2400 })

      const moves = await team.owner.get(`/inventory/${v1}/movements`)
      expect(moves.body.items[0]).toMatchObject({
        type: 'PURCHASE',
        quantity: 10,
        unitCost: 2000,
        balance: 20,
        reference: { kind: 'purchase', id: poId, number: 'PO-00001' },
        by: { id: team.ids.accountant },
      })
      expect(await db.auditLog.count({ where: { action: 'purchase.receive', entityId: poId } })).toBe(1)
    })

    it('receiving twice → 409 BAD_STATUS and stock is unchanged; parallel receives only count once', async () => {
      const again = await team.owner.post(`/purchase-orders/${poId}/receive`).set(CSRF)
      expect(again.status).toBe(409)
      expect(again.body.code).toBe('BAD_STATUS')
      expect((await db.variant.findUniqueOrThrow({ where: { id: v1 } })).stock).toBe(20)

      const po = await team.owner.post('/purchase-orders').set(CSRF).send({ supplierId, items: [{ variantId: v1, quantity: 5, unitCost: 1500 }] })
      await team.owner.post(`/purchase-orders/${po.body.id}/order`).set(CSRF)
      const results = await Promise.all([1, 2, 3].map(() => team.owner.post(`/purchase-orders/${po.body.id}/receive`).set(CSRF)))
      expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409])
      expect((await db.variant.findUniqueOrThrow({ where: { id: v1 } })).stock).toBe(25)
    })

    it('a DRAFT cannot be received; cancel works from DRAFT and ORDERED, not from RECEIVED or CANCELLED', async () => {
      const draft = await team.owner.post('/purchase-orders').set(CSRF).send({ supplierId, items: [{ variantId: v2, quantity: 1, unitCost: 1 }] })
      const recv = await team.owner.post(`/purchase-orders/${draft.body.id}/receive`).set(CSRF)
      expect(recv.status).toBe(409)
      expect(recv.body.code).toBe('BAD_STATUS')

      const cancelled = await team.owner.post(`/purchase-orders/${draft.body.id}/cancel`).set(CSRF)
      expect(cancelled.status).toBe(200)
      expect(cancelled.body.status).toBe('CANCELLED')
      expect((await team.owner.post(`/purchase-orders/${draft.body.id}/cancel`).set(CSRF)).status).toBe(409)
      expect((await team.owner.post(`/purchase-orders/${draft.body.id}/order`).set(CSRF)).status).toBe(409)

      const ordered = await team.owner.post('/purchase-orders').set(CSRF).send({ supplierId, items: [{ variantId: v2, quantity: 1, unitCost: 1 }] })
      await team.owner.post(`/purchase-orders/${ordered.body.id}/order`).set(CSRF)
      expect((await team.owner.post(`/purchase-orders/${ordered.body.id}/cancel`).set(CSRF)).body.status).toBe('CANCELLED')

      const received = await team.owner.post(`/purchase-orders/${poId}/cancel`).set(CSRF)
      expect(received.status).toBe(409)
      expect(received.body.code).toBe('BAD_STATUS')
      expect((await team.owner.post('/purchase-orders/missing/cancel').set(CSRF)).status).toBe(404)
    })

    it('lists with status / supplier filters, q on number and supplier, sort and real totals; GET by id', async () => {
      const all = await team.accountant.get('/purchase-orders')
      expect(all.status).toBe(200)
      const total = all.body.total
      expect(total).toBe(all.body.items.length)
      expect(all.body.items[0]).toHaveProperty('total')
      expect(all.body.items[0].items[0]).toHaveProperty('unitCost')
      expect((await team.owner.get('/purchase-orders?status=RECEIVED')).body.total).toBe(2)
      expect((await team.owner.get('/purchase-orders?status=CANCELLED')).body.total).toBe(2)
      expect((await team.owner.get(`/purchase-orders?supplierId=${supplierId}`)).body.total).toBe(total)
      expect((await team.owner.get('/purchase-orders?q=po-00001')).body.items.map((p: { number: string }) => p.number)).toEqual(['PO-00001'])
      expect((await team.owner.get('/purchase-orders?q=hafeez')).body.total).toBe(total)
      const sorted = await team.owner.get('/purchase-orders?sort=number:asc&pageSize=2')
      expect(sorted.body.items.map((p: { number: string }) => p.number)).toEqual(['PO-00001', 'PO-00002'])
      expect(sorted.body.total).toBe(total)
      expect((await team.owner.get('/purchase-orders?status=LOST')).status).toBe(400)

      const one = await team.owner.get(`/purchase-orders/${poId}`)
      expect(one.body).toMatchObject({ id: poId, number: 'PO-00001', status: 'RECEIVED' })
      expect((await team.owner.get('/purchase-orders/missing')).status).toBe(404)
    })

    it('a supplier with purchase orders cannot be deleted (IN_USE); one without can', async () => {
      const res = await team.owner.delete(`/suppliers/${supplierId}`).set(CSRF)
      expect(res.status).toBe(409)
      expect(res.body.code).toBe('IN_USE')
      const spare = await team.owner.post('/suppliers').set(CSRF).send({ name: 'Spare Supplier' })
      expect((await team.owner.delete(`/suppliers/${spare.body.id}`).set(CSRF)).status).toBe(204)
      expect(await db.auditLog.count({ where: { action: 'supplier.delete', entityId: spare.body.id } })).toBe(1)
    })

    it('a variant on a purchase order cannot be removed from its product (VARIANT_IN_USE)', async () => {
      const p = await createProduct(team.owner, productBody(c, { variants: [{ sku: 'PO-ONLY', name: 'P', options: {}, price: 100 }, { sku: 'KEEP-1', name: 'K', options: {}, price: 100 }] }))
      await team.owner.post('/purchase-orders').set(CSRF).send({ supplierId, items: [{ variantId: p.variants[0].id, quantity: 1, unitCost: 1 }] })
      const res = await team.owner
        .patch(`/products/${p.id}`)
        .set(CSRF)
        .send(productBody(c, { variants: [{ id: p.variants[1].id, sku: 'KEEP-1', name: 'K', options: {}, price: 100 }] }))
      expect(res.status).toBe(409)
      expect(res.body.code).toBe('VARIANT_IN_USE')
    })

    it('STAFF has no access to purchase orders; missing CSRF on a write is 403', async () => {
      expect((await team.staff.get('/purchase-orders')).status).toBe(403)
      expect((await team.staff.post(`/purchase-orders/${poId}/receive`).set(CSRF)).status).toBe(403)
      const noCsrf = await team.owner.post('/purchase-orders').send({ supplierId, items: [{ variantId: v1, quantity: 1, unitCost: 1 }] })
      expect(noCsrf.status).toBe(403)
      expect(noCsrf.body.code).toBe('CSRF')
    })
  })
})
