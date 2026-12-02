import type { INestApplication } from '@nestjs/common'
import request from 'supertest'
import { SHOP_SORTS } from '../src/shared'
import type { StoreProductCard, StoreProductPage } from '../src/shared'
import type { PrismaService } from '../src/prisma/prisma.service'
import { startApp } from './helpers'
import { CACHE_CONTROL, HIDDEN, VISIBLE, VISIBLE_LAPTOPS, allKeys, buildStoreCatalog } from './store-fixture'
import type { StoreFixture } from './store-fixture'

const IMG = (name: string) => `https://res.cloudinary.com/demo/image/upload/v1/products/${name}.png`

describe('GET /store/products', () => {
  let app: INestApplication
  let db: PrismaService
  let f: StoreFixture
  const http = () => request(app.getHttpServer())

  async function list(query: Record<string, string | number> = {}): Promise<StoreProductPage> {
    const res = await http().get('/store/products').query(query)
    expect(res.status).toBe(200)
    return res.body as StoreProductPage
  }
  async function slugs(query: Record<string, string | number> = {}): Promise<string[]> {
    return (await list({ pageSize: 48, ...query })).items.map((i) => i.slug)
  }
  const sorted = (a: readonly string[]) => [...a].sort()

  beforeAll(async () => {
    ;({ app, db } = await startApp())
    f = await buildStoreCatalog(app, db)
  })
  afterAll(async () => {
    await app.close()
  })

  describe('visibility and card shape', () => {
    it('lists only visible products, without login, with the default page size and cache headers', async () => {
      const res = await http().get('/store/products')
      expect(res.status).toBe(200)
      expect(res.headers['cache-control']).toBe(CACHE_CONTROL)
      const page = res.body as StoreProductPage
      expect(page).toMatchObject({ total: VISIBLE.length, page: 1, pageSize: 24 })
      expect(sorted(page.items.map((i) => i.slug))).toEqual(sorted(VISIBLE))
      for (const hidden of HIDDEN) expect(page.items.map((i) => i.slug)).not.toContain(hidden)
    })

    it('builds a full card: lowest active price, hover image, highlights in attribute order, default variant', async () => {
      const { items } = await list({ q: 'strix' })
      expect(items).toEqual<StoreProductCard[]>([
        {
          slug: 'strix-scar-16',
          name: 'Strix Scar 16',
          brand: { slug: 'asus', name: 'Asus' },
          category: { slug: 'laptops', name: 'Laptops' },
          subcategory: { slug: 'gaming', name: 'Gaming' },
          blurb: 'Flagship gaming laptop with a mini LED screen.',
          badge: 'New',
          image: IMG('scar-front'),
          hoverImage: IMG('scar-side'),
          price: 600_000_00,
          compareAtPrice: null,
          rating: 4.8,
          reviewCount: 120,
          inStock: true,
          lowStock: null,
          defaultVariantId: f.variants['SCAR-32'],
          variantCount: 2,
          // ram, screen (NUMBER gets its unit), cpu, weight — the BOOLEAN backlit is skipped
          highlights: ['32GB', '16 inch', 'Intel Core i9-14900HX', '2.1 kg'],
        },
      ])
    })

    it('ignores inactive variants for price, stock, variant count and photos', async () => {
      const [zeph] = (await list({ q: 'zephyrus' })).items
      expect(zeph).toMatchObject({ price: 450_000_00, variantCount: 1, lowStock: 3, inStock: true, defaultVariantId: f.variants['ZEPH-16'] })
      expect(zeph.image).toBe(IMG('zeph'))
      expect(zeph.hoverImage).toBeNull()
    })

    it('defaults to the cheapest in-stock variant and reports low stock 1–5 only', async () => {
      const cards = Object.fromEntries((await list({ pageSize: 48 })).items.map((i) => [i.slug, i]))
      expect(cards['xps-13']).toMatchObject({ price: 400_000_00, defaultVariantId: f.variants['XPS-2'], lowStock: 4, inStock: true })
      expect(cards['tuf-a15']).toMatchObject({ inStock: false, lowStock: null, defaultVariantId: f.variants['TUF-1'] })
      expect(cards['thinkpad-x1-carbon'].lowStock).toBe(1)
      expect(cards['proart-pa27'].lowStock).toBe(5)
      expect(cards['ultrasharp-u27'].lowStock).toBeNull()
      expect(cards['alienware-m18']).toMatchObject({ price: 900_000_00, compareAtPrice: 950_000_00 })
    })

    it('never leaks cost prices, exact stock or internal ids', async () => {
      const page = await list({ pageSize: 48 })
      const keys = allKeys(page)
      for (const k of ['costPrice', 'stock', 'id', 'status', 'lowStockAt', 'unitCost']) expect(keys).not.toContain(k)
    })
  })

  describe('filters', () => {
    it('category and subcategory', async () => {
      expect(sorted(await slugs({ category: 'laptops' }))).toEqual(sorted(VISIBLE_LAPTOPS))
      expect(sorted(await slugs({ category: 'monitors' }))).toEqual(['proart-pa27', 'ultrasharp-u27'])
      expect(sorted(await slugs({ category: 'laptops', subcategory: 'business' }))).toEqual(['latitude-7450', 'thinkpad-x1-carbon', 'xps-13'])
    })

    it('unknown or inactive category / subcategory → empty page, not 404', async () => {
      const queries: Record<string, string>[] = [{ category: 'phones' }, { category: 'tablets' }, { category: 'laptops', subcategory: 'retired' }, { category: 'monitors', subcategory: 'gaming' }]
      for (const q of queries) {
        expect(await list(q)).toEqual({ items: [], total: 0, page: 1, pageSize: 24 })
      }
    })

    it('brand (OR across brands; unknown brands match nothing)', async () => {
      expect(sorted(await slugs({ brand: 'dell' }))).toEqual(['alienware-m18', 'latitude-7450', 'ultrasharp-u27', 'xps-13'])
      expect(sorted(await slugs({ brand: 'dell,lenovo' }))).toEqual(['alienware-m18', 'latitude-7450', 'thinkpad-x1-carbon', 'ultrasharp-u27', 'xps-13'])
      expect(await slugs({ brand: 'dell,nobody' })).toHaveLength(4)
      expect(await slugs({ brand: 'nobody' })).toEqual([])
    })

    it('price range uses the lowest active variant price, inclusive, open ends allowed', async () => {
      expect(sorted(await slugs({ min: 300_000_00, max: 400_000_00 }))).toEqual(['latitude-7450', 'proart-pa27', 'thinkpad-x1-carbon', 'xps-13'])
      expect(sorted(await slugs({ min: 600_000_00 }))).toEqual(['alienware-m18', 'strix-scar-16'])
      expect(sorted(await slugs({ max: 250_000_00 }))).toEqual(['tuf-a15', 'ultrasharp-u27'])
      // Zephyrus has an inactive Rs 100,000 variant: it must not count
      expect(await slugs({ max: 120_000_00 })).toEqual([])
      // bounds beyond a 32-bit integer still work
      expect(await slugs({ min: 10_000_000_000 })).toEqual([])
      expect(await slugs({ max: 10_000_000_000 })).toHaveLength(9)
      // reversed range is swapped
      expect(sorted(await slugs({ min: 400_000_00, max: 300_000_00 }))).toHaveLength(4)
    })

    it('stock=1 keeps products with an in-stock active variant', async () => {
      const inStock = await slugs({ stock: 1 })
      expect(inStock).toHaveLength(8)
      expect(inStock).not.toContain('tuf-a15')
      expect(inStock).toContain('zephyrus-g14')
    })

    it('rating is a minimum', async () => {
      expect(await slugs({ rating: 4 })).toHaveLength(8)
      expect(sorted(await slugs({ rating: 4, brand: 'asus' }))).toEqual(['proart-pa27', 'strix-scar-16', 'tuf-a15', 'zephyrus-g14'])
      expect(await slugs({ rating: 5 })).toEqual([])
    })

    describe('q', () => {
      it('matches name, brand, blurb, SKU, variant name and spec values, case-insensitively', async () => {
        expect(sorted(await slugs({ q: 'OLED' }))).toEqual(['proart-pa27', 'zephyrus-g14'])
        expect(await slugs({ q: 'xps-2' })).toEqual(['xps-13'])
        expect(await slugs({ q: 'graphite' })).toEqual(['xps-13'])
        expect(sorted(await slugs({ q: '14900hx' }))).toEqual(['alienware-m18', 'strix-scar-16'])
        expect(sorted(await slugs({ q: 'lenovo' }))).toEqual(['thinkpad-x1-carbon'])
        expect(sorted(await slugs({ q: 'carbon' }))).toEqual(['latitude-7450', 'thinkpad-x1-carbon'])
      })

      it('needs every word to match', async () => {
        expect(await slugs({ q: 'asus 14900hx' })).toEqual(['strix-scar-16'])
        expect(await slugs({ q: '  carbon   lenovo ' })).toEqual(['thinkpad-x1-carbon'])
        expect(await slugs({ q: 'dell oled' })).toEqual([])
      })

      it('treats LIKE wildcards literally and never matches hidden products or inactive SKUs', async () => {
        expect(await slugs({ q: '%' })).toEqual([])
        expect(await slugs({ q: '_' })).toEqual([])
        expect(await slugs({ q: 'draft' })).toEqual([])
        expect(await slugs({ q: 'retired' })).toEqual([])
        expect(await slugs({ q: 'zeph-old' })).toEqual([])
        expect(await slugs({ q: "'; DROP TABLE \"Product\"; --" })).toEqual([])
        expect(await db.product.count()).toBe(VISIBLE.length + HIDDEN.length)
      })
    })

    describe('spec filters (f.<key>)', () => {
      it('OR within a key, AND across keys', async () => {
        expect(sorted(await slugs({ category: 'laptops', 'f.ram': '32GB' }))).toEqual(['strix-scar-16', 'thinkpad-x1-carbon', 'xps-13'])
        expect(sorted(await slugs({ category: 'laptops', 'f.ram': '32GB,64GB' }))).toEqual(['alienware-m18', 'strix-scar-16', 'thinkpad-x1-carbon', 'xps-13'])
        expect(sorted(await slugs({ category: 'laptops', 'f.ram': '32GB', 'f.backlit': 'true' }))).toEqual(['strix-scar-16', 'thinkpad-x1-carbon'])
        expect(await slugs({ category: 'laptops', 'f.ram': '128GB' })).toEqual([])
      })

      it('numeric range on a NUMBER attribute, inclusive, open ends allowed', async () => {
        expect(sorted(await slugs({ category: 'laptops', 'f.screen': '14..16' }))).toEqual([
          'latitude-7450',
          'strix-scar-16',
          'thinkpad-x1-carbon',
          'tuf-a15',
          'zephyrus-g14',
        ])
        expect(sorted(await slugs({ category: 'laptops', 'f.screen': '..14' }))).toEqual(['latitude-7450', 'thinkpad-x1-carbon', 'xps-13', 'zephyrus-g14'])
        expect(sorted(await slugs({ category: 'laptops', 'f.screen': '16..' }))).toEqual(['alienware-m18', 'strix-scar-16'])
        expect(sorted(await slugs({ category: 'laptops', 'f.screen': '13.4..13.4' }))).toEqual(['xps-13'])
        expect(await slugs({ category: 'laptops', 'f.screen': '1e300..' })).toEqual([])
        expect(await slugs({ category: 'laptops', 'f.screen': '18..13' })).toEqual([])
      })

      it('ignores spec filters without a category, on other categories, non-filterable or unknown keys, and ranges on non-NUMBER keys', async () => {
        expect(await slugs({ 'f.ram': '32GB' })).toHaveLength(VISIBLE.length)
        expect(await slugs({ category: 'monitors', 'f.ram': '32GB' })).toHaveLength(2)
        expect(await slugs({ category: 'laptops', 'f.weight': 'nothing' })).toHaveLength(7)
        expect(await slugs({ category: 'laptops', 'f.nope': 'x' })).toHaveLength(7)
        expect(await slugs({ category: 'laptops', 'f.ram': '1..2' })).toHaveLength(7)
        expect(sorted(await slugs({ category: 'monitors', 'f.panel': 'OLED' }))).toEqual(['proart-pa27'])
      })
    })

    it('combines every filter', async () => {
      const res = await list({
        category: 'laptops',
        brand: 'asus,dell',
        'f.ram': '16GB,64GB',
        stock: 1,
        max: 500_000_00,
        rating: 4,
        sort: 'price_asc',
      })
      expect(res.items.map((i) => i.slug)).toEqual(['latitude-7450', 'zephyrus-g14'])
      expect(res.total).toBe(2)
      const withQ = await list({ category: 'laptops', subcategory: 'gaming', brand: 'asus,dell', q: 'oled', stock: 1 })
      expect(withQ.items.map((i) => i.slug)).toEqual(['zephyrus-g14'])
    })

    it('never answers 400 for malformed parameters', async () => {
      const res = await http().get(
        '/store/products?min=abc&max=-5&rating=9&sort=random&page=-1&pageSize=1000&brand=../x&f.BAD=1&stock=maybe&category=Laptops!&q=' +
          'x'.repeat(500),
      )
      expect(res.status).toBe(200)
      expect(res.body).toMatchObject({ page: 1, pageSize: 24, total: 0 })
      const odd = await http().get('/store/products?brand=asus&brand=dell&pageSize=abc&page=1.5&f.screen=..&f.ram=,,')
      expect(odd.status).toBe(200)
      expect(odd.body).toMatchObject({ page: 1, pageSize: 24, total: 4 })
    })
  })

  describe('sorting and pagination', () => {
    beforeAll(async () => {
      // Orders: Latitude sold 5, TUF sold 3; a cancelled order of 10 ThinkPads does not count
      const customer = await db.customer.create({ data: { name: 'Buyer', phone: '+923000000001' } })
      const order = (number: string, status: 'CONFIRMED' | 'DELIVERED' | 'CANCELLED', items: [string, number][]) =>
        db.order.create({
          data: {
            number,
            customerId: customer.id,
            status,
            subtotal: 1,
            total: 1,
            shipName: 'B',
            shipPhone: '+923000000001',
            shipAddress: 'Street 1',
            shipCity: 'Lahore',
            shipProvince: 'Punjab',
            items: {
              create: items.map(([sku, quantity]) => ({
                variantId: f.variants[sku],
                productName: sku,
                variantName: sku,
                sku,
                unitPrice: 1,
                unitCost: 1,
                quantity,
                lineTotal: quantity,
              })),
            },
          },
        })
      await order('NX-1', 'CONFIRMED', [['LAT-1', 2], ['TUF-1', 3]])
      await order('NX-2', 'DELIVERED', [['LAT-1', 3]])
      await order('NX-3', 'CANCELLED', [['X1-1', 10]])
    })

    const expected: Record<string, string[]> = {
      featured: ['strix-scar-16', 'alienware-m18', 'ultrasharp-u27', 'xps-13', 'zephyrus-g14', 'proart-pa27', 'latitude-7450', 'tuf-a15', 'thinkpad-x1-carbon'],
      newest: ['xps-13', 'zephyrus-g14', 'alienware-m18', 'proart-pa27', 'strix-scar-16', 'ultrasharp-u27', 'thinkpad-x1-carbon', 'latitude-7450', 'tuf-a15'],
      price_asc: ['ultrasharp-u27', 'tuf-a15', 'proart-pa27', 'latitude-7450', 'thinkpad-x1-carbon', 'xps-13', 'zephyrus-g14', 'strix-scar-16', 'alienware-m18'],
      price_desc: ['alienware-m18', 'strix-scar-16', 'zephyrus-g14', 'xps-13', 'thinkpad-x1-carbon', 'latitude-7450', 'proart-pa27', 'tuf-a15', 'ultrasharp-u27'],
      best_selling: ['latitude-7450', 'tuf-a15', 'alienware-m18', 'strix-scar-16', 'ultrasharp-u27', 'xps-13', 'zephyrus-g14', 'proart-pa27', 'thinkpad-x1-carbon'],
      top_rated: ['strix-scar-16', 'alienware-m18', 'ultrasharp-u27', 'xps-13', 'zephyrus-g14', 'proart-pa27', 'latitude-7450', 'tuf-a15', 'thinkpad-x1-carbon'],
    }

    it.each(SHOP_SORTS.map((s) => [s]))('sort=%s', async (sort) => {
      expect(await slugs({ sort })).toEqual(expected[sort])
    })

    it('defaults to featured', async () => {
      expect(await slugs()).toEqual(expected.featured)
    })

    it('breaks ties on slug so equal prices keep a stable order', async () => {
      await db.variant.update({ where: { id: f.variants['LAT-1'] }, data: { price: 380_000_00 } })
      try {
        const asc = await slugs({ sort: 'price_asc' })
        expect(asc.indexOf('latitude-7450')).toBe(asc.indexOf('thinkpad-x1-carbon') - 1)
        const desc = await slugs({ sort: 'price_desc' })
        expect(desc.indexOf('latitude-7450')).toBe(desc.indexOf('thinkpad-x1-carbon') - 1)
      } finally {
        await db.variant.update({ where: { id: f.variants['LAT-1'] }, data: { price: 350_000_00 } })
      }
    })

    it.each(SHOP_SORTS.map((s) => [s]))('pages never repeat or skip (sort=%s, pageSize 2)', async (sort) => {
      const seen: string[] = []
      for (let page = 1; page <= 6; page++) {
        const res = await list({ sort, page, pageSize: 2 })
        expect(res).toMatchObject({ total: 9, page, pageSize: 2 })
        seen.push(...res.items.map((i) => i.slug))
        if (page < 5) expect(res.items).toHaveLength(2)
        if (page === 5) expect(res.items).toHaveLength(1)
        if (page === 6) expect(res.items).toEqual([])
      }
      expect(new Set(seen).size).toBe(seen.length)
      expect(seen).toEqual(expected[sort])
    })

    it('pageSize is clamped to the contract (1–48) by falling back to the default', async () => {
      expect((await list({ pageSize: 48 })).pageSize).toBe(48)
      expect((await list({ pageSize: 1 })).items).toHaveLength(1)
      expect((await list({ pageSize: 0 })).pageSize).toBe(24)
      expect((await list({ pageSize: 49 })).pageSize).toBe(24)
    })
  })
})
