import type { INestApplication } from '@nestjs/common'
import type { PrismaService } from '../src/prisma/prisma.service'
import { createProduct, makeCatalog, makeTeam, resetCatalog, resetDb } from './helpers'
import type { CatalogFixture, Team } from './helpers'

/**
 * A small storefront catalog, built through the real admin API where it matters (attribute parsing)
 * and tuned straight in the database (stock, ratings, dates, inactive categories).
 *
 * Visible (9): 7 laptops (gaming 4, business 3) and 2 monitors.
 * Hidden: a draft, an archived product, one in an inactive subcategory, one in an inactive category,
 * and one whose only variant is inactive.
 */
export interface StoreFixture extends CatalogFixture {
  lenovo: string
  attr: CatalogFixture['attr'] & { weight: string }
  /** product id by slug */
  ids: Record<string, string>
  /** variant id by SKU */
  variants: Record<string, string>
  /** Signed-in admin agents (owner built the catalog) */
  team: Team
}

const photo = (name: string, extra: Record<string, unknown> = {}) => ({
  url: `https://res.cloudinary.com/demo/image/upload/v1/products/${name}.png`,
  publicId: `products/${name}`,
  ...extra,
})

export const VISIBLE_LAPTOPS = [
  'strix-scar-16',
  'zephyrus-g14',
  'tuf-a15',
  'alienware-m18',
  'latitude-7450',
  'xps-13',
  'thinkpad-x1-carbon',
] as const
export const VISIBLE_MONITORS = ['proart-pa27', 'ultrasharp-u27'] as const
export const VISIBLE = [...VISIBLE_LAPTOPS, ...VISIBLE_MONITORS] as const
export const HIDDEN = ['draft-laptop', 'archived-laptop', 'retired-sub-laptop', 'hidden-cat-tablet', 'inactive-variant-laptop'] as const

export async function buildStoreCatalog(app: INestApplication, db: PrismaService): Promise<StoreFixture> {
  await resetDb(db)
  await resetCatalog(db)
  const team = await makeTeam(app, db)
  const c = await makeCatalog(db)
  const lenovo = (await db.brand.create({ data: { name: 'Lenovo', slug: 'lenovo' } })).id
  const weight = (await db.attribute.create({ data: { categoryId: c.laptops, key: 'weight', name: 'Weight', type: 'TEXT', filterable: false, sortOrder: 4 } })).id
  const retired = await db.subcategory.create({ data: { categoryId: c.laptops, name: 'Retired', slug: 'retired', sortOrder: 9, active: false } })
  const tablets = await db.category.create({ data: { name: 'Tablets', slug: 'tablets', sortOrder: 2, active: false } })
  const tabletSub = await db.subcategory.create({ data: { categoryId: tablets.id, name: 'Android', slug: 'android' } })

  const laptopAttrs = (ram: string, screen: string, cpu: string, backlit?: string) => [
    { attributeId: c.attr.ram, value: ram },
    { attributeId: c.attr.screen, value: screen },
    { attributeId: c.attr.cpu, value: cpu },
    ...(backlit ? [{ attributeId: c.attr.backlit, value: backlit }] : []),
    { attributeId: weight, value: '2.1 kg' },
  ]
  const v = (sku: string, price: number, extra: Record<string, unknown> = {}) => ({
    sku,
    name: sku,
    options: { color: 'Black' },
    price,
    costPrice: Math.round(price * 0.8),
    ...extra,
  })
  const base = { status: 'ACTIVE', images: [photo('default')] }

  const specs: { body: Record<string, unknown>; stock: Record<string, number>; rating?: number; reviews?: number; ageDays: number }[] = [
    {
      body: {
        ...base,
        name: 'Strix Scar 16',
        subcategoryId: c.gaming,
        brandId: c.asus,
        blurb: 'Flagship gaming laptop with a mini LED screen.',
        featured: true,
        badge: 'New',
        attributes: laptopAttrs('32GB', '16', 'Intel Core i9-14900HX', 'yes'),
        images: [photo('scar-front', { alt: 'Front' }), photo('scar-side'), photo('scar-64', { variantSku: 'SCAR-64' })],
        variants: [v('SCAR-32', 600_000_00, { name: 'Scar 32GB', options: { color: 'Black', memory: '32GB' } }), v('SCAR-64', 750_000_00, { name: 'Scar 64GB' })],
      },
      stock: { 'SCAR-32': 10, 'SCAR-64': 2 },
      rating: 4.8,
      reviews: 120,
      ageDays: 10,
    },
    {
      body: {
        ...base,
        name: 'Zephyrus G14',
        subcategoryId: c.gaming,
        brandId: c.asus,
        blurb: 'Small and light OLED gaming laptop.',
        attributes: laptopAttrs('16GB', '14', 'Ryzen 9 8945HS', 'yes'),
        images: [photo('zeph'), photo('zeph-old', { variantSku: 'ZEPH-OLD' })],
        variants: [v('ZEPH-16', 450_000_00), v('ZEPH-OLD', 100_000_00, { active: false })],
      },
      stock: { 'ZEPH-16': 3, 'ZEPH-OLD': 50 },
      rating: 4.5,
      reviews: 80,
      ageDays: 2,
    },
    {
      body: {
        ...base,
        name: 'TUF A15',
        subcategoryId: c.gaming,
        brandId: c.asus,
        blurb: 'Tough budget gaming laptop for students.',
        attributes: laptopAttrs('16GB', '15.6', 'Ryzen 7 7735HS', 'no'),
        variants: [v('TUF-1', 250_000_00)],
      },
      stock: { 'TUF-1': 0 },
      rating: 4.0,
      reviews: 200,
      ageDays: 30,
    },
    {
      body: {
        ...base,
        name: 'Alienware M18',
        subcategoryId: c.gaming,
        brandId: c.dell,
        blurb: 'Huge desktop replacement for serious gamers.',
        attributes: laptopAttrs('64GB', '18', 'Intel Core i9-14900HX', 'yes'),
        variants: [v('AW-1', 900_000_00, { compareAtPrice: 950_000_00 })],
      },
      stock: { 'AW-1': 7 },
      rating: 4.8,
      reviews: 50,
      ageDays: 5,
    },
    {
      body: {
        ...base,
        name: 'Latitude 7450',
        subcategoryId: c.business,
        brandId: c.dell,
        blurb: 'Business laptop with a carbon fibre lid.',
        attributes: laptopAttrs('16GB', '14', 'Intel Core Ultra 7', 'no'),
        variants: [v('LAT-1', 350_000_00)],
      },
      stock: { 'LAT-1': 20 },
      rating: 4.2,
      reviews: 30,
      ageDays: 20,
    },
    {
      body: {
        ...base,
        name: 'XPS 13',
        subcategoryId: c.business,
        brandId: c.dell,
        blurb: 'Tiny premium ultrabook for travel.',
        attributes: laptopAttrs('32GB', '13.4', 'Intel Core Ultra 7'),
        variants: [v('XPS-1', 400_000_00, { name: 'Platinum 16GB' }), v('XPS-2', 420_000_00, { name: 'Graphite 32GB' })],
      },
      stock: { 'XPS-1': 0, 'XPS-2': 4 },
      rating: 4.6,
      reviews: 90,
      ageDays: 1,
    },
    {
      body: {
        ...base,
        name: 'ThinkPad X1 Carbon',
        subcategoryId: c.business,
        brandId: lenovo,
        blurb: 'Light business laptop with a great keyboard.',
        attributes: laptopAttrs('32GB', '14', 'Intel Core Ultra 7', 'yes'),
        variants: [v('X1-1', 380_000_00)],
      },
      stock: { 'X1-1': 1 },
      ageDays: 15,
    },
    {
      body: {
        ...base,
        name: 'ProArt PA27',
        subcategoryId: c.monitorSub,
        brandId: c.asus,
        blurb: 'Colour accurate OLED monitor for creators.',
        attributes: [{ attributeId: c.attr.panel, value: 'OLED' }],
        variants: [v('PA-1', 300_000_00)],
      },
      stock: { 'PA-1': 5 },
      rating: 4.3,
      reviews: 10,
      ageDays: 8,
    },
    {
      body: {
        ...base,
        name: 'UltraSharp U27',
        subcategoryId: c.monitorSub,
        brandId: c.dell,
        blurb: 'Sharp IPS office monitor with USB-C.',
        attributes: [{ attributeId: c.attr.panel, value: 'IPS' }],
        variants: [v('U27-1', 150_000_00)],
      },
      stock: { 'U27-1': 12 },
      rating: 4.7,
      reviews: 40,
      ageDays: 12,
    },
    // ---- hidden ----
    {
      body: {
        name: 'Draft Laptop',
        status: 'DRAFT',
        subcategoryId: c.gaming,
        brandId: c.asus,
        blurb: 'Not ready yet, still a draft product.',
        attributes: laptopAttrs('16GB', '15', 'Ryzen 5'),
        variants: [v('DRAFT-1', 200_000_00)],
      },
      stock: { 'DRAFT-1': 9 },
      ageDays: 0,
    },
    {
      body: {
        ...base,
        name: 'Archived Laptop',
        subcategoryId: c.gaming,
        brandId: c.dell,
        blurb: 'Old model that is no longer sold here.',
        attributes: laptopAttrs('16GB', '15', 'Ryzen 5'),
        variants: [v('ARCH-1', 200_000_00)],
      },
      stock: { 'ARCH-1': 9 },
      ageDays: 0,
    },
    {
      body: {
        ...base,
        name: 'Retired Sub Laptop',
        subcategoryId: retired.id,
        brandId: c.asus,
        blurb: 'Lives in a subcategory that was switched off.',
        attributes: laptopAttrs('16GB', '15', 'Ryzen 5'),
        variants: [v('RET-1', 200_000_00)],
      },
      stock: { 'RET-1': 9 },
      ageDays: 0,
    },
    {
      body: {
        ...base,
        name: 'Hidden Cat Tablet',
        subcategoryId: tabletSub.id,
        brandId: c.asus,
        blurb: 'Lives in a category that was switched off.',
        variants: [v('TAB-1', 200_000_00)],
      },
      stock: { 'TAB-1': 9 },
      ageDays: 0,
    },
    {
      body: {
        ...base,
        name: 'Inactive Variant Laptop',
        subcategoryId: c.gaming,
        brandId: c.asus,
        blurb: 'Every variant of this one is switched off.',
        attributes: laptopAttrs('16GB', '15', 'Ryzen 5'),
        variants: [v('OFF-1', 200_000_00, { active: false })],
      },
      stock: { 'OFF-1': 9 },
      ageDays: 0,
    },
  ]

  const ids: Record<string, string> = {}
  const variants: Record<string, string> = {}
  const now = Date.now()
  for (const s of specs) {
    const p = await createProduct(team.owner, s.body)
    ids[p.slug] = p.id
    for (const pv of p.variants) {
      variants[pv.sku] = pv.id
      await db.variant.update({ where: { id: pv.id }, data: { stock: s.stock[pv.sku] ?? 0 } })
    }
    await db.product.update({
      where: { id: p.id },
      data: { rating: s.rating ?? 0, reviewCount: s.reviews ?? 0, createdAt: new Date(now - s.ageDays * 86_400_000) },
    })
  }
  await db.product.update({ where: { id: ids['archived-laptop'] }, data: { status: 'ARCHIVED' } })

  return { ...c, lenovo, attr: { ...c.attr, weight }, ids, variants, team }
}

/** Every key anywhere in a JSON value. */
export function allKeys(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) value.forEach((v) => allKeys(v, out))
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      out.add(k)
      allKeys(v, out)
    }
  }
  return out
}

export const CACHE_CONTROL = 'public, max-age=30, s-maxage=60, stale-while-revalidate=300'
