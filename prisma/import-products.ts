/**
 * Adds the products in product-sheet.json (the cleaned supplier sheet) to the store.
 *
 *   npm run db:import-products
 *
 * Safe to run again: products are matched by SKU (the sheet's product code) and only missing ones are created, so
 * edits made in the admin are never overwritten. Point DATABASE_URL at the live database to import there.
 */
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { PrismaClient, type Prisma } from '@prisma/client'
import dotenv from 'dotenv'
import { toPaisa } from '../src/shared'
import { firstFreeSlug, slugify } from '../src/catalog/slug'

export interface SheetProduct {
  /** The sheet's product code; becomes the SKU */
  code: string
  name: string
  brand: string
  category: string
  subcategory: string
  /** Rupees; null when the sheet has no price yet */
  price: number | null
  inStock: boolean
  blurb: string
  description: string | null
  images: string[]
  /** Set when the product must stay hidden until someone checks it */
  hold?: 'no-price' | 'check'
}

export interface Sheet {
  categories: { name: string; slug: string; sortOrder: number; subcategories: { name: string; slug: string; sortOrder: number }[] }[]
  products: SheetProduct[]
}

/** The sheet only says "In Stock", without a quantity. Correct the real numbers under Inventory in the admin. */
export const OPENING_STOCK = 10

const CHUNK = 100

/** Hidden when it is held back or could not be bought or shown properly. */
export function statusFor(p: SheetProduct): 'ACTIVE' | 'DRAFT' {
  return p.hold || p.price === null || p.images.length === 0 ? 'DRAFT' : 'ACTIVE'
}

export function readSheet(): Sheet {
  return JSON.parse(readFileSync(path.resolve(__dirname, 'product-sheet.json'), 'utf8')) as Sheet
}

export async function importProducts(prisma: PrismaClient, sheet: Sheet = readSheet()) {
  // ---- Categories and brands (existing ones are left as they are) ----
  const subcategoryIds = new Map<string, string>()
  for (const c of sheet.categories) {
    const category = await prisma.category.upsert({
      where: { slug: c.slug },
      create: { name: c.name, slug: c.slug, sortOrder: c.sortOrder },
      update: {},
    })
    for (const s of c.subcategories) {
      const sub = await prisma.subcategory.upsert({
        where: { categoryId_slug: { categoryId: category.id, slug: s.slug } },
        create: { categoryId: category.id, name: s.name, slug: s.slug, sortOrder: s.sortOrder },
        update: {},
      })
      subcategoryIds.set(`${c.slug}/${s.slug}`, sub.id)
    }
  }
  const brandIds = new Map<string, string>()
  for (const name of new Set(sheet.products.map((p) => p.brand))) {
    const brand = await prisma.brand.upsert({ where: { slug: slugify(name) }, create: { name, slug: slugify(name) }, update: {} })
    brandIds.set(name, brand.id)
  }

  // ---- Products ----
  const existing = await prisma.variant.findMany({ where: { sku: { in: sheet.products.map((p) => p.code) } }, select: { sku: true } })
  const done = new Set(existing.map((v) => v.sku))
  const missing = sheet.products.filter((p) => !done.has(p.code))
  const slugs = new Set((await prisma.product.findMany({ select: { slug: true } })).map((p) => p.slug))

  for (let at = 0; at < missing.length; at += CHUNK) {
    const products: Prisma.ProductCreateManyInput[] = []
    const variants: Prisma.VariantCreateManyInput[] = []
    const images: Prisma.ProductImageCreateManyInput[] = []
    const movements: Prisma.StockMovementCreateManyInput[] = []
    for (const p of missing.slice(at, at + CHUNK)) {
      const subcategoryId = subcategoryIds.get(`${p.category}/${p.subcategory}`)
      if (!subcategoryId) throw new Error(`${p.code}: unknown category ${p.category}/${p.subcategory}`)
      const base = p.brand === 'Generic' ? p.name : `${p.brand} ${p.name}`
      const slug = firstFreeSlug(slugify(base) || `product-${p.code}`, slugs)
      slugs.add(slug)
      const productId = randomUUID()
      const variantId = randomUUID()
      const stock = p.inStock ? OPENING_STOCK : 0
      products.push({
        id: productId,
        subcategoryId,
        brandId: brandIds.get(p.brand)!,
        name: p.name,
        slug,
        blurb: p.blurb,
        description: p.description,
        status: statusFor(p),
      })
      // No price yet: 0 on a hidden draft; the admin asks for a real price before it can be saved
      variants.push({ id: variantId, productId, sku: p.code, name: 'Standard', options: {}, price: toPaisa(p.price ?? 0), stock })
      p.images.forEach((url, sortOrder) => images.push({ productId, url, alt: p.name, sortOrder }))
      // Stock always equals the sum of its movements
      if (stock > 0) movements.push({ variantId, type: 'ADJUSTMENT', quantity: stock, note: 'Opening stock (product sheet: In Stock)' })
    }
    await prisma.$transaction(
      [
        prisma.product.createMany({ data: products }),
        prisma.variant.createMany({ data: variants }),
        prisma.productImage.createMany({ data: images }),
        prisma.stockMovement.createMany({ data: movements }),
      ],
    )
  }
  return {
    created: missing.length,
    alreadyThere: done.size,
    published: missing.filter((p) => statusFor(p) === 'ACTIVE').length,
    drafts: missing.filter((p) => statusFor(p) === 'DRAFT').length,
  }
}

if (require.main === module) {
  dotenv.config({ path: path.resolve(__dirname, '../.env'), quiet: true })
  const prisma = new PrismaClient()
  importProducts(prisma)
    .then((r) => console.log(`Created ${r.created} products (${r.published} published, ${r.drafts} hidden drafts). ${r.alreadyThere} were already there.`))
    .catch((err) => {
      console.error(err)
      process.exitCode = 1
    })
    .finally(() => prisma.$disconnect())
}
