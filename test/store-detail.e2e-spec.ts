import type { INestApplication } from '@nestjs/common'
import request from 'supertest'
import type { StoreCategory, StoreProductDetail, StoreSuggestions } from '../src/shared'
import type { PrismaService } from '../src/prisma/prisma.service'
import { startApp } from './helpers'
import { CACHE_CONTROL, HIDDEN, allKeys, buildStoreCatalog } from './store-fixture'
import type { StoreFixture } from './store-fixture'

const IMG = (name: string) => `https://res.cloudinary.com/demo/image/upload/v1/products/${name}.png`

describe('storefront detail, categories and suggestions', () => {
  let app: INestApplication
  let db: PrismaService
  let f: StoreFixture
  const http = () => request(app.getHttpServer())

  beforeAll(async () => {
    ;({ app, db } = await startApp())
    f = await buildStoreCatalog(app, db)
    await db.brand.create({ data: { name: 'Ghost', slug: 'ghost' } })
  })
  afterAll(async () => {
    await app.close()
  })

  describe('GET /store/products/:slug', () => {
    it('returns the full detail with active variants, specs in attribute order and related products', async () => {
      const res = await http().get('/store/products/strix-scar-16')
      expect(res.status).toBe(200)
      expect(res.headers['cache-control']).toBe(CACHE_CONTROL)
      const p = res.body as StoreProductDetail
      expect(p).toMatchObject({
        slug: 'strix-scar-16',
        name: 'Strix Scar 16',
        brand: { slug: 'asus', name: 'Asus', logo: null },
        category: { slug: 'laptops', name: 'Laptops' },
        subcategory: { slug: 'gaming', name: 'Gaming' },
        blurb: 'Flagship gaming laptop with a mini LED screen.',
        description: null,
        badge: 'New',
        rating: 4.8,
        reviewCount: 120,
        model3d: null,
        variant3d: null,
      })
      expect(p.images).toEqual([
        { url: IMG('scar-front'), alt: 'Front', variantId: null },
        { url: IMG('scar-side'), alt: null, variantId: null },
        { url: IMG('scar-64'), alt: null, variantId: f.variants['SCAR-64'] },
      ])
      expect(p.specs).toEqual([
        { key: 'ram', name: 'Memory', value: '32GB', unit: 'GB' },
        { key: 'screen', name: 'Screen', value: '16', unit: 'inch' },
        { key: 'backlit', name: 'Backlit keys', value: 'Yes', unit: null },
        { key: 'cpu', name: 'Processor', value: 'Intel Core i9-14900HX', unit: null },
        { key: 'weight', name: 'Weight', value: '2.1 kg', unit: null },
      ])
      expect(p.variants).toEqual([
        {
          id: f.variants['SCAR-32'],
          sku: 'SCAR-32',
          name: 'Scar 32GB',
          options: { color: 'Black', memory: '32GB' },
          price: 600_000_00,
          compareAtPrice: null,
          lowStock: null,
          inStock: true,
          image: null,
        },
        {
          id: f.variants['SCAR-64'],
          sku: 'SCAR-64',
          name: 'Scar 64GB',
          options: { color: 'Black' },
          price: 750_000_00,
          compareAtPrice: null,
          lowStock: 2,
          inStock: true,
          image: IMG('scar-64'),
        },
      ])
      // same subcategory first (best rating first), then the rest of the category; never itself or monitors
      expect(p.related.map((r) => r.slug)).toEqual(['alienware-m18', 'zephyrus-g14', 'tuf-a15', 'xps-13', 'latitude-7450', 'thinkpad-x1-carbon'])
      expect(p.related[0]).toMatchObject({ price: 900_000_00, brand: { slug: 'dell', name: 'Dell' }, defaultVariantId: f.variants['AW-1'] })
    })

    it('hides inactive variants, their photos and exact stock above 5', async () => {
      const p = (await http().get('/store/products/zephyrus-g14')).body as StoreProductDetail
      expect(p.variants.map((v) => v.sku)).toEqual(['ZEPH-16'])
      expect(p.variants[0]).toMatchObject({ lowStock: 3, inStock: true })
      expect(p.images.map((i) => i.url)).toEqual([IMG('zeph')])

      const tuf = (await http().get('/store/products/tuf-a15')).body as StoreProductDetail
      expect(tuf.variants[0]).toMatchObject({ lowStock: null, inStock: false })
      const lat = (await http().get('/store/products/latitude-7450')).body as StoreProductDetail
      expect(lat.variants[0]).toMatchObject({ lowStock: null, inStock: true })
    })

    it('sorts variants by sortOrder, then price', async () => {
      const p = (await http().get('/store/products/xps-13')).body as StoreProductDetail
      expect(p.variants.map((v) => [v.sku, v.inStock, v.lowStock])).toEqual([
        ['XPS-1', false, null],
        ['XPS-2', true, 4],
      ])
    })

    it('related stays within visible products of the same category, at most 8', async () => {
      const p = (await http().get('/store/products/ultrasharp-u27')).body as StoreProductDetail
      expect(p.related.map((r) => r.slug)).toEqual(['proart-pa27'])
    })

    it('leaks no cost price, exact stock or admin fields', async () => {
      const p = (await http().get('/store/products/strix-scar-16')).body
      const keys = allKeys(p)
      for (const k of ['costPrice', 'stock', 'lowStockAt', 'status', 'active', 'publicId', 'unitCost']) expect(keys).not.toContain(k)
    })

    it.each([...HIDDEN, 'no-such-product', 'STRIX-SCAR-16', 'strix%20scar', '..%2F..%2Fetc'].map((s) => [s]))('404 for %s', async (slug) => {
      const res = await http().get(`/store/products/${slug}`)
      expect(res.status).toBe(404)
      expect(res.body).toMatchObject({ statusCode: 404, code: 'NOT_FOUND' })
      expect(res.headers['cache-control']).not.toBe(CACHE_CONTROL)
    })

    it('404s once the product’s category is switched off', async () => {
      await db.category.update({ where: { id: f.monitors }, data: { active: false } })
      try {
        expect((await http().get('/store/products/proart-pa27')).status).toBe(404)
        expect((await http().get('/store/products?category=monitors')).body.total).toBe(0)
      } finally {
        await db.category.update({ where: { id: f.monitors }, data: { active: true } })
      }
    })
  })

  describe('GET /store/categories', () => {
    it('returns active categories with active subcategories and visible product counts', async () => {
      const res = await http().get('/store/categories')
      expect(res.status).toBe(200)
      expect(res.headers['cache-control']).toBe(CACHE_CONTROL)
      expect(res.body.items).toEqual<StoreCategory[]>([
        {
          slug: 'laptops',
          name: 'Laptops',
          description: null,
          image: null,
          productCount: 7,
          subcategories: [
            { slug: 'gaming', name: 'Gaming', image: null, productCount: 4 },
            { slug: 'business', name: 'Business', image: null, productCount: 3 },
          ],
        },
        {
          slug: 'monitors',
          name: 'Monitors',
          description: null,
          image: null,
          productCount: 2,
          subcategories: [{ slug: 'monitors', name: 'Monitors', image: null, productCount: 2 }],
        },
      ])
      expect(allKeys(res.body)).not.toContain('id')
    })

    it('keeps an active subcategory with no products (count 0)', async () => {
      const sub = await db.subcategory.create({ data: { categoryId: f.laptops, name: 'Creative', slug: 'creative', sortOrder: 5 } })
      try {
        const laptops = (await http().get('/store/categories')).body.items[0] as StoreCategory
        expect(laptops.subcategories.at(-1)).toEqual({ slug: 'creative', name: 'Creative', image: null, productCount: 0 })
      } finally {
        await db.subcategory.delete({ where: { id: sub.id } })
      }
    })
  })

  describe('GET /store/suggest', () => {
    async function suggest(q: string | undefined): Promise<StoreSuggestions> {
      const res = await http().get('/store/suggest').query(q === undefined ? {} : { q })
      expect(res.status).toBe(200)
      expect(res.headers['cache-control']).toBe(CACHE_CONTROL)
      return res.body as StoreSuggestions
    }
    const EMPTY = { products: [], categories: [], brands: [] }

    it('needs at least 2 characters', async () => {
      expect(await suggest(undefined)).toEqual(EMPTY)
      expect(await suggest('')).toEqual(EMPTY)
      expect(await suggest('z')).toEqual(EMPTY)
      expect(await suggest('  z  ')).toEqual(EMPTY)
    })

    it('suggests products with brand, image and price', async () => {
      const s = await suggest('zeph')
      expect(s.products).toEqual([{ slug: 'zephyrus-g14', name: 'Zephyrus G14', brand: 'Asus', image: IMG('zeph'), price: 450_000_00 }])
      expect(s.brands).toEqual([])
    })

    it('uses the same every-word matching as the shop search', async () => {
      expect((await suggest('asus 14900hx')).products.map((p) => p.slug)).toEqual(['strix-scar-16'])
      expect((await suggest('xps-2')).products.map((p) => p.slug)).toEqual(['xps-13'])
      expect((await suggest('dell oled')).products).toEqual([])
    })

    it('suggests brands and caps products at 6', async () => {
      const s = await suggest('de')
      expect(s.brands).toEqual([{ slug: 'dell', name: 'Dell' }])
      const many = await suggest('la') // "laptop" appears in most blurbs
      expect(many.products.length).toBeLessThanOrEqual(6)
      expect(many.categories).toContainEqual({ slug: 'laptops', name: 'Laptops', subcategory: null, subcategoryName: null })
    })

    it('suggests subcategories under their category', async () => {
      const s = await suggest('gam')
      expect(s.categories).toEqual([{ slug: 'laptops', name: 'Laptops', subcategory: 'gaming', subcategoryName: 'Gaming' }])
      const busi = await suggest('busi')
      expect(busi.categories).toEqual([{ slug: 'laptops', name: 'Laptops', subcategory: 'business', subcategoryName: 'Business' }])
    })

    it('never suggests hidden products, inactive categories or brands without visible products', async () => {
      expect(await suggest('draft')).toEqual(EMPTY)
      expect(await suggest('tablet')).toEqual(EMPTY)
      expect(await suggest('retired')).toEqual(EMPTY)
      expect(await suggest('ghost')).toEqual(EMPTY)
      expect(await suggest('%%')).toEqual(EMPTY)
    })

    it('leaks nothing private', async () => {
      const keys = allKeys(await suggest('as'))
      for (const k of ['costPrice', 'stock', 'id']) expect(keys).not.toContain(k)
    })
  })
})
