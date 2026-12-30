import type { INestApplication } from '@nestjs/common'
import request from 'supertest'
import type { PrismaService } from '../src/prisma/prisma.service'
import { CSRF, createProduct, makeCatalog, makeTeam, productBody, resetCatalog, resetDb, startApp } from './helpers'
import type { CatalogFixture, Team } from './helpers'

describe('sheet import', () => {
  let app: INestApplication
  let db: PrismaService
  let team: Team
  let c: CatalogFixture
  const row = (sku: string, over: Record<string, unknown> = {}) => ({
    sku,
    name: `Power bank ${sku}`,
    subcategoryId: c.gaming,
    brand: 'Asus',
    blurb: 'A 20000mAh power bank with fast charging.',
    price: 4_500_00,
    stock: 10,
    images: ['https://example.com/a.jpg', 'https://example.com/b.jpg'],
    ...over,
  })
  const send = (products: unknown[], as: keyof Omit<Team, 'ids'> = 'manager') => team[as].post('/products/import').set(CSRF).send({ products })

  beforeAll(async () => {
    ;({ app, db } = await startApp())
    await resetDb(db)
    team = await makeTeam(app, db)
  })
  beforeEach(async () => {
    await resetCatalog(db)
    c = await makeCatalog(db)
  })
  afterAll(() => app.close())

  it('publishes complete rows, keeps the others hidden, and records opening stock', async () => {
    const res = await send([row('01860', { compareAtPrice: 5_000_00 }), row('no-price', { price: null }), row('no-photo', { images: [], stock: 0 })])
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ created: 3, published: 1, skipped: [] })

    const saved = await db.variant.findMany({ orderBy: { sku: 'asc' }, include: { movements: true, product: { include: { images: { orderBy: { sortOrder: 'asc' } } } } } })
    expect(saved.map((v) => [v.sku, v.product.status, v.price, v.compareAtPrice, v.stock])).toEqual([
      ['01860', 'ACTIVE', 4_500_00, 5_000_00, 10],
      ['NO-PHOTO', 'DRAFT', 4_500_00, null, 0],
      ['NO-PRICE', 'DRAFT', 0, null, 10],
    ])
    expect(saved[0].product.images.map((i) => i.url)).toEqual(['https://example.com/a.jpg', 'https://example.com/b.jpg'])
    expect(saved[0].movements).toMatchObject([{ type: 'ADJUSTMENT', quantity: 10, userId: team.ids.manager }])
    expect(saved[1].movements).toEqual([])

    const store = await request(app.getHttpServer()).get('/store/products')
    expect(store.body.items.map((p: { name: string }) => p.name)).toEqual(['Power bank 01860'])
  })

  it('never changes a product whose code is already in the shop', async () => {
    const mine = await createProduct(team.owner, productBody(c, { name: 'Keep me', variants: [{ sku: 'OLD-1', name: 'Base', options: {}, price: 100_00 }] }))
    const check = await team.manager.post('/products/import/check').set(CSRF).send({ skus: ['old-1', 'NEW-1'] })
    expect(check.body).toEqual({ existing: ['OLD-1'] })

    expect((await send([row('old-1'), row('new-1')])).body).toEqual({ created: 1, published: 1, skipped: ['OLD-1'] })
    expect((await send([row('old-1'), row('new-1')])).body).toEqual({ created: 0, published: 0, skipped: expect.arrayContaining(['OLD-1', 'NEW-1']) })
    expect(await db.product.findUnique({ where: { id: mine.id } })).toMatchObject({ name: 'Keep me' })
    expect(await db.product.count()).toBe(2)
  })

  it('reuses brands whatever the capitals, creates new ones once, and keeps slugs unique', async () => {
    const res = await send([row('a-1', { name: 'Same name', brand: 'ASUS' }), row('a-2', { name: 'Same name', brand: 'Joyroom' }), row('a-3', { name: 'Same name', brand: 'joyroom' })])
    expect(res.status).toBe(200)
    expect((await db.brand.findMany({ orderBy: { name: 'asc' } })).map((b) => b.name)).toEqual(['Asus', 'Dell', 'Joyroom'])
    expect((await db.product.findMany({ select: { slug: true } })).map((p) => p.slug).sort()).toEqual(['same-name', 'same-name-2', 'same-name-3'])
  })

  it('refuses bad rows and adds nothing from that request', async () => {
    for (const [bad, field] of [
      [{ images: ['javascript:alert(1)'] }, 'products.1.images.0'],
      [{ price: 0 }, 'products.1.price'],
      [{ stock: -1 }, 'products.1.stock'],
      [{ compareAtPrice: 100 }, 'products.1.compareAtPrice'],
      [{ subcategoryId: 'gone' }, 'products.1.subcategoryId'],
    ] as const) {
      const res = await send([row('ok-1'), row('bad-1', bad)])
      expect(res.status).toBe(400)
      expect(Object.keys(res.body.fields)).toEqual([field])
    }
    expect((await send([row('twice'), row('TWICE')])).status).toBe(400)
    expect(await db.product.count()).toBe(0)
  })

  it('takes a full batch of long descriptions', async () => {
    const res = await send(Array.from({ length: 50 }, (_, i) => row(`long-${i}`, { description: 'x'.repeat(5000) })))
    expect(res.body).toMatchObject({ created: 50, published: 50 })
  })

  it('is for owners and managers only', async () => {
    for (const who of ['accountant', 'staff'] as const) {
      expect((await send([row('x-1')], who)).status).toBe(403)
      expect((await team[who].post('/products/import/check').set(CSRF).send({ skus: [] })).status).toBe(403)
    }
    expect((await request(app.getHttpServer()).post('/products/import').set(CSRF).send({ products: [row('x-1')] })).status).toBe(401)
  })
})
