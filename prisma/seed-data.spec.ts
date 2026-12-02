import { products } from './catalog-snapshot'
import {
  CATEGORY_TREE,
  buildAttributes,
  buildSeedProducts,
  costFromPrice,
  mapCategory,
  specToAttributeKey,
  usdToPaisa,
} from './seed-data'

describe('usdToPaisa', () => {
  it('converts at Rs 280 per dollar, rounded to the nearest Rs 100', () => {
    expect(usdToPaisa(2199)).toBe(61_570_000) // 615,720 -> Rs 615,700
    expect(usdToPaisa(1)).toBe(30_000) // 280 -> Rs 300
    expect(usdToPaisa(119)).toBe(3_330_000) // 33,320 -> Rs 33,300
    expect(usdToPaisa(189)).toBe(5_290_000) // 52,920 -> Rs 52,900
    expect(usdToPaisa(0)).toBe(0)
  })

  it('always lands on a whole Rs 100', () => {
    for (const p of products) expect(usdToPaisa(p.price) % 10_000).toBe(0)
  })
})

describe('category mapping', () => {
  const known = new Set(CATEGORY_TREE.flatMap((c) => c.subcategories.map((s) => `${c.slug}/${s.slug}`)))

  it('maps every catalog product to a known subcategory', () => {
    for (const p of products) {
      const { category, subcategory } = mapCategory(p.category)
      expect(known.has(`${category}/${subcategory}`)).toBe(true)
    }
  })

  it('builds the Laptops / Desktops / Monitors / Accessories tree', () => {
    expect(CATEGORY_TREE.map((c) => c.name)).toEqual(['Laptops', 'Desktops', 'Monitors', 'Accessories'])
    expect(CATEGORY_TREE[0].subcategories.map((s) => s.name)).toEqual([
      'Gaming',
      'Business',
      'Creative Pro',
      'Everyday',
      'Ultrabooks',
    ])
  })
})

describe('buildSeedProducts', () => {
  const seed = buildSeedProducts(products)

  it('keeps every catalog product', () => {
    expect(seed).toHaveLength(products.length)
    expect(new Set(seed.map((p) => p.slug)).size).toBe(products.length)
  })

  it('gives every product exactly one variant, with unique SKUs', () => {
    for (const p of seed) expect(p.variants).toHaveLength(1)
    const skus = seed.flatMap((p) => p.variants.map((v) => v.sku))
    expect(new Set(skus).size).toBe(skus.length)
    expect(skus).toContain('NX-NOCTIS-STUDIO-16')
  })

  it('prices the variant in paisa with cost below price', () => {
    for (const p of seed) {
      for (const v of p.variants) {
        expect(v.costPrice).toBeLessThan(v.price)
        expect(v.costPrice % 10_000).toBe(0)
        if (v.compareAtPrice !== null) expect(v.compareAtPrice).toBeGreaterThan(v.price)
      }
    }
    expect(costFromPrice(61_570_000)).toBe(52_330_000) // 523,345 -> Rs 523,300
  })

  it('builds the variant name and options from the first finish and the Memory spec', () => {
    const studio = seed.find((p) => p.slug === 'noctis-studio-16')!
    expect(studio.variants[0]).toMatchObject({
      name: 'Graphite · 32GB · 2TB',
      options: { color: 'Graphite', memory: '32GB', storage: '2TB' },
      stock: 7,
      lowStockAt: 3,
    })
    const mouse = seed.find((p) => p.slug === 'mx-master-4')!
    expect(mouse.variants[0].name).toBe('Graphite')
    expect(mouse.variants[0].options).toEqual({ color: 'Graphite' })
    expect(mouse.variants[0].stock).toBe(12)
  })

  it('marks badged products as featured and keeps the 3D model link', () => {
    for (const p of seed) {
      const src = products.find((x) => x.id === p.slug)!
      expect(p.featured).toBe(Boolean(src.badge))
      expect(p.model3d).toBe(src.model ?? 'laptop')
      expect(p.variant3d).toBe(src.variant)
      expect(p.status).toBe('ACTIVE')
      expect(p.imageUrl).toBe(src.image)
    }
  })
})

describe('attributes', () => {
  const attributes = buildAttributes(products)
  const seed = buildSeedProducts(products)

  it('folds label variants into one key', () => {
    expect(specToAttributeKey('CPU')).toBe('processor')
    expect(specToAttributeKey('Chip')).toBe('processor')
    expect(specToAttributeKey('Port')).toBe('ports')
    expect(specToAttributeKey('Ports')).toBe('ports')
  })

  it('knows every spec label in the catalog', () => {
    for (const p of products) for (const s of p.specs) expect(() => specToAttributeKey(s.label)).not.toThrow()
  })

  it('has no duplicate keys or names within a category', () => {
    for (const c of CATEGORY_TREE) {
      const list = attributes.filter((a) => a.categorySlug === c.slug)
      expect(new Set(list.map((a) => a.key)).size).toBe(list.length)
      expect(new Set(list.map((a) => a.name.toLowerCase())).size).toBe(list.length)
    }
  })

  it('gives laptops Processor, Graphics, Memory, Storage and Display', () => {
    const laptopKeys = attributes.filter((a) => a.categorySlug === 'laptops').map((a) => a.key)
    expect(laptopKeys).toEqual(expect.arrayContaining(['processor', 'graphics', 'memory', 'storage', 'display']))
  })

  it('uses SELECT with options for repeated values and TEXT otherwise', () => {
    const memory = attributes.find((a) => a.categorySlug === 'laptops' && a.key === 'memory')!
    expect(memory.type).toBe('SELECT')
    expect(memory.unit).toBe('GB')
    expect(memory.options).toContain('32GB')
    const security = attributes.find((a) => a.categorySlug === 'laptops' && a.key === 'security')!
    expect(security.type).toBe('TEXT')
    expect(security.options).toEqual([])
  })

  it('gives each product at most one value per key, all defined on its category', () => {
    for (const p of seed) {
      const keys = p.attributes.map((a) => a.key)
      expect(new Set(keys).size).toBe(keys.length)
      for (const v of p.attributes) {
        const def = attributes.find((a) => a.categorySlug === p.categorySlug && a.key === v.key)
        expect(def).toBeDefined()
        if (def!.type === 'SELECT') expect(def!.options).toContain(v.value)
      }
    }
  })

  it('splits the Memory spec into memory and storage with numeric values', () => {
    const titan = seed.find((p) => p.slug === 'msi-titan-18')!
    expect(titan.attributes.find((a) => a.key === 'memory')).toMatchObject({ value: '96GB', numberValue: 96 })
    expect(titan.attributes.find((a) => a.key === 'storage')).toMatchObject({ value: '6TB', numberValue: 6144 })
  })
})
