import type { INestApplication } from '@nestjs/common'
import request from 'supertest'
import type { StoreFacets } from '../src/shared'
import type { PrismaService } from '../src/prisma/prisma.service'
import { startApp } from './helpers'
import { CACHE_CONTROL, allKeys, buildStoreCatalog } from './store-fixture'

describe('GET /store/facets', () => {
  let app: INestApplication
  let db: PrismaService
  const http = () => request(app.getHttpServer())

  async function facets(query: Record<string, string | number> = {}): Promise<StoreFacets> {
    const res = await http().get('/store/facets').query(query)
    expect(res.status).toBe(200)
    return res.body as StoreFacets
  }
  const brandCounts = (f: StoreFacets) => Object.fromEntries(f.brands.map((b) => [b.slug, b.count]))
  const spec = (f: StoreFacets, key: string) => f.specs.find((s) => s.key === key)
  const optionCounts = (f: StoreFacets, key: string) => Object.fromEntries(spec(f, key)!.options.map((o) => [o.value, o.count]))

  beforeAll(async () => {
    ;({ app, db } = await startApp())
    await buildStoreCatalog(app, db)
    // A brand without visible products never shows up
    await db.brand.create({ data: { name: 'Ghost', slug: 'ghost' } })
  })
  afterAll(async () => {
    await app.close()
  })

  it('counts everything visible when nothing is selected', async () => {
    const res = await http().get('/store/facets')
    expect(res.status).toBe(200)
    expect(res.headers['cache-control']).toBe(CACHE_CONTROL)
    const f = res.body as StoreFacets
    expect(f.total).toBe(9)
    expect(f.categories).toEqual([
      {
        slug: 'laptops',
        name: 'Laptops',
        count: 7,
        subcategories: [
          { slug: 'gaming', name: 'Gaming', count: 4 },
          { slug: 'business', name: 'Business', count: 3 },
        ],
      },
      { slug: 'monitors', name: 'Monitors', count: 2, subcategories: [{ slug: 'monitors', name: 'Monitors', count: 2 }] },
    ])
    expect(f.brands).toEqual([
      { slug: 'asus', value: 'asus', label: 'Asus', count: 4 },
      { slug: 'dell', value: 'dell', label: 'Dell', count: 4 },
      { slug: 'lenovo', value: 'lenovo', label: 'Lenovo', count: 1 },
    ])
    expect(f.price).toEqual({ min: 150_000_00, max: 900_000_00 })
    expect(f.inStock).toBe(8)
    expect(f.ratings).toEqual([
      { rating: 4, count: 8 },
      { rating: 3, count: 8 },
      { rating: 2, count: 8 },
      { rating: 1, count: 8 },
    ])
    expect(f.specs).toEqual([])
  })

  it('brand counts ignore the brand filter (multi-select), everything else respects it', async () => {
    const f = await facets({ brand: 'dell' })
    expect(f.total).toBe(4)
    expect(brandCounts(f)).toEqual({ asus: 4, dell: 4, lenovo: 1 })
    expect(f.categories.map((c) => [c.slug, c.count, c.subcategories.map((s) => [s.slug, s.count])])).toEqual([
      ['laptops', 3, [['gaming', 1], ['business', 2]]],
      ['monitors', 1, [['monitors', 1]]],
    ])
    expect(f.price).toEqual({ min: 150_000_00, max: 900_000_00 })
    expect(f.inStock).toBe(4)
  })

  it('category counts ignore the category filter; brand counts follow it', async () => {
    const f = await facets({ category: 'monitors' })
    expect(f.total).toBe(2)
    expect(f.categories.map((c) => [c.slug, c.count])).toEqual([
      ['laptops', 7],
      ['monitors', 2],
    ])
    expect(brandCounts(f)).toEqual({ asus: 1, dell: 1 })
    expect(f.price).toEqual({ min: 150_000_00, max: 300_000_00 })
  })

  it('price range ignores min/max; stock count ignores stock; rating counts ignore rating', async () => {
    const byPrice = await facets({ min: 400_000_00 })
    expect(byPrice.total).toBe(4)
    expect(byPrice.price).toEqual({ min: 150_000_00, max: 900_000_00 })
    expect(brandCounts(byPrice)).toEqual({ asus: 2, dell: 2 })

    const byStock = await facets({ stock: 1 })
    expect(byStock.total).toBe(8)
    expect(byStock.inStock).toBe(8)

    const byRating = await facets({ rating: 5 })
    expect(byRating.total).toBe(0)
    expect(byRating.ratings).toEqual([
      { rating: 5, count: 0 },
      { rating: 4, count: 8 },
      { rating: 3, count: 8 },
      { rating: 2, count: 8 },
      { rating: 1, count: 8 },
    ])
    expect(byRating.price).toBeNull()
    expect(byRating.brands).toEqual([])
  })

  it('spec facets for the chosen category: filterable attributes only, in attribute order', async () => {
    const f = await facets({ category: 'laptops' })
    expect(f.total).toBe(7)
    expect(f.specs.map((s) => [s.key, s.name, s.type, s.unit])).toEqual([
      ['ram', 'Memory', 'SELECT', 'GB'],
      ['screen', 'Screen', 'NUMBER', 'inch'],
      ['backlit', 'Backlit keys', 'BOOLEAN', null],
      ['cpu', 'Processor', 'TEXT', null],
    ])
    expect(spec(f, 'ram')!.options).toEqual([
      { value: '16GB', label: '16GB', count: 3 },
      { value: '32GB', label: '32GB', count: 3 },
      { value: '64GB', label: '64GB', count: 1 },
    ])
    expect(spec(f, 'ram')!.range).toBeNull()
    expect(spec(f, 'screen')!.range).toEqual({ min: 13.4, max: 18 })
    expect(spec(f, 'backlit')!.options).toEqual([
      { value: 'false', label: 'No', count: 2 },
      { value: 'true', label: 'Yes', count: 4 },
    ])
    expect(optionCounts(f, 'cpu')).toEqual({ 'Intel Core i9-14900HX': 2, 'Intel Core Ultra 7': 3, 'Ryzen 7 7735HS': 1, 'Ryzen 9 8945HS': 1 })
  })

  it('a spec’s own counts ignore its own filter; other groups respect it (AND across keys)', async () => {
    const f = await facets({ category: 'laptops', 'f.ram': '32GB' })
    expect(f.total).toBe(3)
    expect(optionCounts(f, 'ram')).toEqual({ '16GB': 3, '32GB': 3, '64GB': 1 })
    // backlit within 32GB laptops: Strix and ThinkPad have backlit=true, XPS has no value; false has 0 → left out
    expect(optionCounts(f, 'backlit')).toEqual({ true: 2 })
    expect(brandCounts(f)).toEqual({ asus: 1, dell: 1, lenovo: 1 })
    expect(spec(f, 'screen')!.range).toEqual({ min: 13.4, max: 16 })

    const both = await facets({ category: 'laptops', 'f.ram': '32GB', 'f.backlit': 'true' })
    expect(both.total).toBe(2)
    expect(optionCounts(both, 'ram')).toEqual({ '16GB': 1, '32GB': 2, '64GB': 1 })
    expect(optionCounts(both, 'backlit')).toEqual({ true: 2 })
  })

  it('NUMBER range ignores its own filter', async () => {
    const f = await facets({ category: 'laptops', 'f.screen': '16..' })
    expect(f.total).toBe(2)
    expect(spec(f, 'screen')!.range).toEqual({ min: 13.4, max: 18 })
    expect(optionCounts(f, 'ram')).toEqual({ '32GB': 1, '64GB': 1 })
    const lenovo = await facets({ category: 'laptops', brand: 'lenovo' })
    expect(spec(lenovo, 'screen')!.range).toEqual({ min: 14, max: 14 })
  })

  it('keeps selected options with zero count and drops other zero options', async () => {
    const f = await facets({ category: 'laptops', brand: 'lenovo', 'f.ram': '16GB,128GB' })
    expect(f.total).toBe(0)
    expect(brandCounts(f)).toEqual({ asus: 2, dell: 1, lenovo: 0 })
    expect(optionCounts(f, 'ram')).toEqual({ '16GB': 0, '32GB': 1, '128GB': 0 })
    expect(f.price).toBeNull()

    const unknownBrand = await facets({ brand: 'ghost' })
    expect(unknownBrand.total).toBe(0)
    expect(brandCounts(unknownBrand)).toEqual({ asus: 4, dell: 4, lenovo: 1, ghost: 0 })
    expect(brandCounts(await facets({ brand: 'nobody-at-all' }))).toEqual({ asus: 4, dell: 4, lenovo: 1 })
  })

  it('keeps a selected subcategory with zero count', async () => {
    const f = await facets({ category: 'laptops', subcategory: 'business', brand: 'asus' })
    expect(f.total).toBe(0)
    const laptops = f.categories.find((c) => c.slug === 'laptops')!
    expect(laptops.subcategories).toEqual([
      { slug: 'gaming', name: 'Gaming', count: 3 },
      { slug: 'business', name: 'Business', count: 0 },
    ])
  })

  it('no spec facets without a category; spec filters are then ignored', async () => {
    const f = await facets({ 'f.ram': '32GB' })
    expect(f.specs).toEqual([])
    expect(f.total).toBe(9)
  })

  it('unknown or inactive category → total 0 and no specs', async () => {
    for (const category of ['phones', 'tablets']) {
      const f = await facets({ category })
      expect(f.total).toBe(0)
      expect(f.specs).toEqual([])
      expect(f.categories.map((c) => c.slug)).toEqual(['laptops', 'monitors'])
    }
  })

  it('q narrows every group', async () => {
    const f = await facets({ q: 'oled' })
    expect(f.total).toBe(2)
    expect(brandCounts(f)).toEqual({ asus: 2 })
    expect(f.categories.map((c) => [c.slug, c.count])).toEqual([
      ['laptops', 1],
      ['monitors', 1],
    ])
  })

  it('never 400s on malformed filters and leaks nothing private', async () => {
    const res = await http().get('/store/facets?min=x&rating=0&sort=bad&f.=1&f.ram=..&category=LAPTOPS&brand=%00')
    expect(res.status).toBe(200)
    expect(res.body.total).toBe(9)
    const keys = allKeys(res.body)
    for (const k of ['costPrice', 'stock', 'id']) expect(keys).not.toContain(k)
  })
})
