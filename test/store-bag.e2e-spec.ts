import type { INestApplication } from '@nestjs/common'
import request from 'supertest'
import type { BagQuoteLine } from '../src/shared'
import { createApp } from '../src/create-app'
import type { PrismaService } from '../src/prisma/prisma.service'
import { CSRF, startApp } from './helpers'
import { allKeys, buildStoreCatalog } from './store-fixture'
import type { StoreFixture } from './store-fixture'

const IMG = (name: string) => `https://res.cloudinary.com/demo/image/upload/v1/products/${name}.png`

describe('POST /store/bag/quote', () => {
  let app: INestApplication
  let db: PrismaService
  let f: StoreFixture
  const http = () => request(app.getHttpServer())
  const quote = (lines: unknown) => http().post('/store/bag/quote').set(CSRF).send({ lines })

  beforeAll(async () => {
    ;({ app, db } = await startApp())
    f = await buildStoreCatalog(app, db)
  })
  afterAll(async () => {
    await app.close()
  })

  it('prices lines from the database and reports ok / reduced / out_of_stock / unavailable', async () => {
    const res = await quote([
      { variantId: f.variants['SCAR-32'], quantity: 2 },
      { variantId: f.variants['SCAR-64'], quantity: 5 },
      { variantId: f.variants['TUF-1'], quantity: 1 },
      { variantId: f.variants['ZEPH-OLD'], quantity: 1 },
      { variantId: 'no-such-variant', quantity: 1 },
    ])
    expect(res.status).toBe(200)
    expect(res.headers['cache-control']).toBe('no-store')
    const lines = res.body.lines as BagQuoteLine[]
    expect(lines).toEqual<BagQuoteLine[]>([
      {
        variantId: f.variants['SCAR-32'],
        slug: 'strix-scar-16',
        productName: 'Strix Scar 16',
        variantName: 'Scar 32GB',
        sku: 'SCAR-32',
        image: IMG('scar-front'),
        price: 600_000_00,
        compareAtPrice: null,
        quantity: 2,
        available: 9,
        status: 'ok',
      },
      {
        variantId: f.variants['SCAR-64'],
        slug: 'strix-scar-16',
        productName: 'Strix Scar 16',
        variantName: 'Scar 64GB',
        sku: 'SCAR-64',
        image: IMG('scar-64'),
        price: 750_000_00,
        compareAtPrice: null,
        quantity: 2,
        available: 2,
        status: 'reduced',
      },
      {
        variantId: f.variants['TUF-1'],
        slug: 'tuf-a15',
        productName: 'TUF A15',
        variantName: 'TUF-1',
        sku: 'TUF-1',
        image: IMG('default'),
        price: 250_000_00,
        compareAtPrice: null,
        quantity: 0,
        available: 0,
        status: 'out_of_stock',
      },
      {
        // unavailable lines say nothing about the variant (it may belong to a draft)
        variantId: f.variants['ZEPH-OLD'],
        slug: '',
        productName: '',
        variantName: '',
        sku: '',
        image: null,
        price: 0,
        compareAtPrice: null,
        quantity: 0,
        available: 0,
        status: 'unavailable',
      },
      {
        variantId: 'no-such-variant',
        slug: '',
        productName: '',
        variantName: '',
        sku: '',
        image: null,
        price: 0,
        compareAtPrice: null,
        quantity: 0,
        available: 0,
        status: 'unavailable',
      },
    ])
    expect(res.body.subtotal).toBe(2 * 600_000_00 + 2 * 750_000_00)
  })

  it('marks variants of hidden products unavailable', async () => {
    const res = await quote(['DRAFT-1', 'ARCH-1', 'RET-1', 'TAB-1', 'OFF-1'].map((sku) => ({ variantId: f.variants[sku], quantity: 1 })))
    expect(res.status).toBe(200)
    const skus = ['DRAFT-1', 'ARCH-1', 'RET-1', 'TAB-1', 'OFF-1']
    expect(res.body.lines).toEqual(
      skus.map((sku) => ({
        variantId: f.variants[sku],
        slug: '',
        productName: '',
        variantName: '',
        sku: '',
        image: null,
        price: 0,
        compareAtPrice: null,
        quantity: 0,
        available: 0,
        status: 'unavailable',
      })),
    )
    expect(res.body.subtotal).toBe(0)
  })

  it('caps available at 9, keeps compare-at prices and merges duplicate lines', async () => {
    const res = await quote([
      { variantId: f.variants['LAT-1'], quantity: 9 },
      { variantId: f.variants['AW-1'], quantity: 4 },
      { variantId: f.variants['AW-1'], quantity: 4 },
    ])
    expect(res.status).toBe(200)
    expect(res.body.lines.map((l: BagQuoteLine) => [l.sku, l.quantity, l.available, l.status, l.compareAtPrice])).toEqual([
      ['LAT-1', 9, 9, 'ok', null],
      ['AW-1', 7, 7, 'reduced', 950_000_00],
    ])
    expect(res.body.subtotal).toBe(9 * 350_000_00 + 7 * 900_000_00)
  })

  it('reflects the current stock and price on every call', async () => {
    await db.variant.update({ where: { id: f.variants['U27-1'] }, data: { price: 140_000_00, stock: 1 } })
    const res = await quote([{ variantId: f.variants['U27-1'], quantity: 3 }])
    expect(res.body.lines[0]).toMatchObject({ price: 140_000_00, quantity: 1, available: 1, status: 'reduced' })
    expect(res.body.subtotal).toBe(140_000_00)
  })

  it('accepts an empty bag', async () => {
    const res = await quote([])
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ lines: [], subtotal: 0 })
  })

  it.each([
    ['no body', undefined],
    ['quantity 0', [{ variantId: 'x', quantity: 0 }]],
    ['quantity 10', [{ variantId: 'x', quantity: 10 }]],
    ['fractional quantity', [{ variantId: 'x', quantity: 1.5 }]],
    ['quantity as text', [{ variantId: 'x', quantity: '2' }]],
    ['empty variant id', [{ variantId: '', quantity: 1 }]],
    ['variant id too long', [{ variantId: 'x'.repeat(41), quantity: 1 }]],
    ['51 lines', Array.from({ length: 51 }, (_, i) => ({ variantId: `v${i}`, quantity: 1 }))],
  ])('400 VALIDATION for %s', async (_name, lines) => {
    const res = lines === undefined ? await http().post('/store/bag/quote').set(CSRF).send({}) : await quote(lines)
    expect(res.status).toBe(400)
    expect(res.body).toMatchObject({ statusCode: 400, code: 'VALIDATION' })
  })

  it('403 without the CSRF header', async () => {
    const res = await http().post('/store/bag/quote').send({ lines: [] })
    expect(res.status).toBe(403)
    expect(res.body).toMatchObject({ code: 'CSRF' })
  })

  it('leaks no cost price or stock', async () => {
    const res = await quote(Object.values(f.variants).map((variantId) => ({ variantId, quantity: 1 })).slice(0, 50))
    expect(res.status).toBe(200)
    const keys = allKeys(res.body)
    for (const k of ['costPrice', 'stock', 'unitCost']) expect(keys).not.toContain(k)
  })
})

// Own app with the production limit (60 per minute per IP)
describe('bag quote rate limit', () => {
  let app: INestApplication

  beforeAll(async () => {
    app = await createApp({ loginLimit: 1000 })
  })
  afterAll(async () => {
    await app.close()
  })

  it('answers the 61st quote in a minute with 429, without touching GET routes', async () => {
    const send = () => request(app.getHttpServer()).post('/store/bag/quote').set(CSRF).send({ lines: [] })
    for (let i = 0; i < 60; i++) expect((await send()).status).toBe(200)
    const last = await send()
    expect(last.status).toBe(429)
    expect(last.body).toMatchObject({ statusCode: 429, code: 'RATE_LIMITED' })
    for (let i = 0; i < 3; i++) expect((await request(app.getHttpServer()).get('/store/categories')).status).toBe(200)
  })

  it('keeps the login limit separate from the bag limit', async () => {
    const res = await request(app.getHttpServer()).post('/auth/login').set(CSRF).send({ email: 'nobody@noctis.pk', password: 'wrong-password' })
    expect(res.status).toBe(401)
  })
})
