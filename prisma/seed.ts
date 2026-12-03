/**
 * Idempotent database seed: run it as often as you like. It only creates rows that
 * are missing, so a second run changes nothing and never overwrites admin edits
 * (including the owner's password).
 *
 *   npm run seed -w @noctis/db
 */
import path from 'node:path'
import { PrismaClient } from '@prisma/client'
import argon2 from 'argon2'
import dotenv from 'dotenv'
import { products as catalog } from './catalog-snapshot'
import { CONTENT_KEYS, CONTENT_SCHEMAS } from '../src/shared'
import { addMonths, dateColumn, daysInMonth, karachiDate } from '../src/common/karachi'
import { initialLastRunOn } from '../src/expenses/recurring-rule'
import {
  CATEGORY_TREE,
  EXPENSE_CATEGORIES,
  SAMPLE_DISCOUNTS,
  SAMPLE_EXPENSES,
  SAMPLE_RECURRING,
  buildAttributes,
  buildBrands,
  buildSeedProducts,
  type CatalogProduct,
} from './seed-data'

export interface SeedSummary {
  categories: number
  subcategories: number
  attributes: number
  brands: number
  products: number
  variants: number
  images: number
  attributeValues: number
  purchaseMovements: number
  expenseCategories: number
  expenses: number
  recurringExpenses: number
  discountCodes: number
  siteContent: number
  owners: number
  created: {
    products: number
    variants: number
    movements: number
    owner: boolean
    expenses: number
    recurringExpenses: number
    discountCodes: number
    /** Old-format site content rows removed so the website and admin use the defaults */
    siteContentReset: number
  }
}

type Log = (msg: string) => void

export async function seed(prisma: PrismaClient, log: Log = console.log): Promise<SeedSummary> {
  const source = catalog as unknown as CatalogProduct[]
  const seedProducts = buildSeedProducts(source)
  const attributes = buildAttributes(source)
  const created = { products: 0, variants: 0, movements: 0, owner: false, expenses: 0, recurringExpenses: 0, discountCodes: 0, siteContentReset: 0 }

  // ---- Categories and subcategories ----
  const categoryIds = new Map<string, string>()
  const subcategoryIds = new Map<string, string>() // "category/sub" -> id
  for (const c of CATEGORY_TREE) {
    const category = await prisma.category.upsert({
      where: { slug: c.slug },
      create: { name: c.name, slug: c.slug, sortOrder: c.sortOrder },
      update: {},
    })
    categoryIds.set(c.slug, category.id)
    for (const s of c.subcategories) {
      const sub = await prisma.subcategory.upsert({
        where: { categoryId_slug: { categoryId: category.id, slug: s.slug } },
        create: { categoryId: category.id, name: s.name, slug: s.slug, sortOrder: s.sortOrder },
        update: {},
      })
      subcategoryIds.set(`${c.slug}/${s.slug}`, sub.id)
    }
  }

  // ---- Attributes ----
  const attributeIds = new Map<string, string>() // "category/key" -> id
  for (const a of attributes) {
    const categoryId = categoryIds.get(a.categorySlug)!
    const row = await prisma.attribute.upsert({
      where: { categoryId_key: { categoryId, key: a.key } },
      create: {
        categoryId,
        key: a.key,
        name: a.name,
        type: a.type,
        unit: a.unit,
        options: a.options,
        filterable: a.filterable,
        sortOrder: a.sortOrder,
      },
      update: {},
    })
    attributeIds.set(`${a.categorySlug}/${a.key}`, row.id)
  }

  // ---- Brands ----
  const brandIds = new Map<string, string>()
  for (const b of buildBrands(source)) {
    const row = await prisma.brand.upsert({ where: { slug: b.slug }, create: b, update: {} })
    brandIds.set(b.name, row.id)
  }

  // ---- Products, images, attribute values, variants and opening stock ----
  for (const p of seedProducts) {
    await prisma.$transaction(async (tx) => {
      let product = await tx.product.findUnique({ where: { slug: p.slug } })
      if (!product) {
        product = await tx.product.create({
          data: {
            subcategoryId: subcategoryIds.get(`${p.categorySlug}/${p.subcategorySlug}`)!,
            brandId: brandIds.get(p.brand)!,
            name: p.name,
            slug: p.slug,
            blurb: p.blurb,
            badge: p.badge,
            rating: p.rating,
            reviewCount: p.reviewCount,
            model3d: p.model3d,
            variant3d: p.variant3d,
            status: p.status,
            featured: p.featured,
          },
        })
        created.products++
      }

      const image = await tx.productImage.findFirst({ where: { productId: product.id, url: p.imageUrl } })
      if (!image) {
        await tx.productImage.create({ data: { productId: product.id, url: p.imageUrl, alt: p.name, sortOrder: 0 } })
      }

      for (const v of p.attributes) {
        const attributeId = attributeIds.get(`${p.categorySlug}/${v.key}`)!
        await tx.productAttributeValue.upsert({
          where: { productId_attributeId: { productId: product.id, attributeId } },
          create: { productId: product.id, attributeId, value: v.value, numberValue: v.numberValue },
          update: {},
        })
      }

      for (const [i, v] of p.variants.entries()) {
        const existing = await tx.variant.findUnique({ where: { sku: v.sku } })
        if (existing) continue
        const variant = await tx.variant.create({
          data: {
            productId: product.id,
            sku: v.sku,
            name: v.name,
            options: v.options,
            price: v.price,
            compareAtPrice: v.compareAtPrice,
            costPrice: v.costPrice,
            stock: v.stock,
            lowStockAt: v.lowStockAt,
            sortOrder: i,
          },
        })
        created.variants++
        // Opening stock goes through the ledger so the cached stock always equals the sum of movements
        await tx.stockMovement.create({
          data: {
            variantId: variant.id,
            type: 'PURCHASE',
            quantity: v.stock,
            unitCost: v.costPrice,
            note: 'Opening stock (seed)',
          },
        })
        created.movements++
      }
      // A far-away hosted database (Neon) needs more than the 5 s default for one product's rows
    }, { maxWait: 20_000, timeout: 120_000 })
  }

  // ---- Expense categories ----
  for (const e of EXPENSE_CATEGORIES) {
    await prisma.expenseCategory.upsert({ where: { name: e.name }, create: e, update: {} })
  }
  const expenseCategoryIds = new Map(
    (await prisma.expenseCategory.findMany({ where: { name: { in: EXPENSE_CATEGORIES.map((e) => e.name) } } })).map((c) => [c.name, c.id]),
  )

  // ---- Sample expenses and recurring expenses (only into empty tables, so deleting them sticks) ----
  // SEED_SAMPLE_DATA=false (live database) skips the sample expenses, recurring expenses and discount codes.
  const samples = process.env.SEED_SAMPLE_DATA !== 'false'
  const today = karachiDate()
  const thisMonth = today.slice(0, 7)
  if (samples && (await prisma.expense.count()) === 0) {
    for (const e of SAMPLE_EXPENSES) {
      const month = addMonths(thisMonth, -e.monthsAgo)
      const lastDay = e.monthsAgo === 0 ? Number(today.slice(8, 10)) : daysInMonth(month)
      const date = `${month}-${String(Math.min(e.day, lastDay)).padStart(2, '0')}`
      await prisma.expense.create({
        data: {
          categoryId: expenseCategoryIds.get(e.category)!,
          title: e.title,
          amount: e.amount,
          date: dateColumn(date),
          paymentMethod: e.paymentMethod,
          vendor: e.vendor ?? null,
          note: 'Sample expense (seed)',
        },
      })
      created.expenses++
    }
  }
  if (samples && (await prisma.recurringExpense.count()) === 0) {
    for (const r of SAMPLE_RECURRING) {
      // Same rule as POST /recurring-expenses: no back-fill when this month's day has already passed
      const lastRunOn = initialLastRunOn(r.dayOfMonth, today)
      await prisma.recurringExpense.create({
        data: {
          categoryId: expenseCategoryIds.get(r.category)!,
          title: r.title,
          amount: r.amount,
          dayOfMonth: r.dayOfMonth,
          paymentMethod: r.paymentMethod,
          lastRunOn: lastRunOn ? dateColumn(lastRunOn) : null,
        },
      })
      created.recurringExpenses++
    }
  }

  // ---- Discount codes (only when there are none) ----
  if (samples && (await prisma.discountCode.count()) === 0) {
    const result = await prisma.discountCode.createMany({ data: SAMPLE_DISCOUNTS, skipDuplicates: true })
    created.discountCodes = result.count
  }

  // ---- Site content ----
  // Nothing is written: missing blocks use CONTENT_DEFAULTS. Rows that no longer match their block's schema (the
  // pre-editor seed wrote other shapes) are removed so the admin shows the defaults; valid rows are never touched.
  for (const row of await prisma.siteContent.findMany({ where: { key: { in: CONTENT_KEYS } } })) {
    const schema = CONTENT_SCHEMAS[row.key as (typeof CONTENT_KEYS)[number]]
    if (!schema.safeParse(row.value).success) {
      await prisma.siteContent.delete({ where: { key: row.key } })
      created.siteContentReset++
    }
  }

  // ---- Owner ----
  const email = process.env.SEED_OWNER_EMAIL?.trim().toLowerCase()
  const password = process.env.SEED_OWNER_PASSWORD
  if (!email || !password) {
    log('! SEED_OWNER_EMAIL or SEED_OWNER_PASSWORD is missing — skipped the owner user.')
  } else {
    const existing = await prisma.user.findUnique({ where: { email } })
    if (!existing) {
      const passwordHash = await argon2.hash(password, { type: argon2.argon2id })
      await prisma.user.create({ data: { email, name: 'Store Owner', role: 'OWNER', passwordHash } })
      created.owner = true
    }
  }

  const [
    categories,
    subcategories,
    attributeCount,
    brands,
    productCount,
    variants,
    images,
    attributeValues,
    purchaseMovements,
    expenseCategories,
    expenses,
    recurringExpenses,
    discountCodes,
    siteContent,
    owners,
  ] = await Promise.all([
    prisma.category.count(),
    prisma.subcategory.count(),
    prisma.attribute.count(),
    prisma.brand.count(),
    prisma.product.count(),
    prisma.variant.count(),
    prisma.productImage.count(),
    prisma.productAttributeValue.count(),
    prisma.stockMovement.count({ where: { type: 'PURCHASE' } }),
    prisma.expenseCategory.count(),
    prisma.expense.count(),
    prisma.recurringExpense.count(),
    prisma.discountCode.count(),
    prisma.siteContent.count(),
    prisma.user.count({ where: { role: 'OWNER' } }),
  ])

  const summary: SeedSummary = {
    categories,
    subcategories,
    attributes: attributeCount,
    brands,
    products: productCount,
    variants,
    images,
    attributeValues,
    purchaseMovements,
    expenseCategories,
    expenses,
    recurringExpenses,
    discountCodes,
    siteContent,
    owners,
    created,
  }

  log(
    [
      'Seed complete.',
      `  categories ${categories}, subcategories ${subcategories}, attributes ${attributeCount}, brands ${brands}`,
      `  products ${productCount}, variants ${variants}, images ${images}, attribute values ${attributeValues}`,
      `  PURCHASE movements ${purchaseMovements}, expense categories ${expenseCategories}, site content ${siteContent}, owners ${owners}`,
      `  expenses ${expenses}, recurring expenses ${recurringExpenses}, discount codes ${discountCodes}`,
      `  created this run: ${created.products} products, ${created.variants} variants, ${created.movements} movements, owner ${created.owner ? 'yes' : 'no'}`,
      `  created this run: ${created.expenses} expenses, ${created.recurringExpenses} recurring, ${created.discountCodes} discount codes; ` +
        `${created.siteContentReset} old site content rows reset to defaults`,
    ].join('\n'),
  )
  return summary
}

// Run only when executed directly (tsx prisma/seed.ts), not when imported by tests.
const isMain = require.main === module

if (isMain) {
  dotenv.config({ path: path.resolve(__dirname, '../.env'), quiet: true })
  const prisma = new PrismaClient()
  seed(prisma)
    .catch((err) => {
      console.error(err)
      process.exitCode = 1
    })
    .finally(() => prisma.$disconnect())
}
