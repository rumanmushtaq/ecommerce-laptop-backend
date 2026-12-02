import { Injectable } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import type { ShopFilters, StoreCategory, StoreProductCard, StoreProductDetail, StoreProductPage, StoreSuggestions, StoreVariant } from '../shared'
import { ApiException } from '../common/api-exception'
import { escapeLike } from '../common/list'
import { PrismaService } from '../prisma/prisma.service'
import { optionLabel } from './store-facets'
import {
  VISIBLE_FROM,
  VISIBLE_WHERE,
  allConditions,
  and,
  cardQuery,
  filterConditions,
  lowStock,
  searchCondition,
  searchWords,
  sortSql,
  toCard,
  visibleImagesSql,
  visibleProductExists,
  wordsMatch,
} from './store-sql'
import type { CardRow } from './store-sql'

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const RELATED_LIMIT = 8

const notFound = () => new ApiException(404, 'NOT_FOUND', 'Product not found')

@Injectable()
export class StoreService {
  constructor(private readonly db: PrismaService) {}

  // ---------- Product list ----------

  /** One statement for the page, one for the total. */
  async products(f: ShopFilters, pageSize: number): Promise<StoreProductPage> {
    const where = allConditions(filterConditions(f))
    const skip = (f.page - 1) * pageSize
    const [rows, [{ total }]] = await Promise.all([
      this.db.$queryRaw<CardRow[]>(cardQuery(where, sortSql(f.sort), skip, pageSize)),
      this.db.$queryRaw<{ total: number }[]>`SELECT COUNT(*)::int AS "total" ${VISIBLE_FROM} WHERE ${and(where)}`,
    ])
    return { items: rows.map(toCard), total, page: f.page, pageSize }
  }

  // ---------- Product detail ----------

  async product(slug: string): Promise<StoreProductDetail> {
    if (!SLUG.test(slug) || slug.length > 200) throw notFound()
    const p = await this.db.product.findFirst({
      where: {
        slug,
        status: 'ACTIVE',
        subcategory: { active: true, category: { active: true } },
        variants: { some: { active: true } },
      },
      select: {
        id: true,
        slug: true,
        name: true,
        blurb: true,
        description: true,
        badge: true,
        rating: true,
        reviewCount: true,
        model3d: true,
        variant3d: true,
        brand: { select: { slug: true, name: true, logoUrl: true } },
        subcategory: { select: { id: true, slug: true, name: true, category: { select: { id: true, slug: true, name: true } } } },
        images: {
          where: { OR: [{ variantId: null }, { variant: { active: true } }] },
          orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
          select: { url: true, alt: true, variantId: true },
        },
        attributes: { select: { value: true, attribute: { select: { key: true, name: true, unit: true, type: true, sortOrder: true } } } },
        variants: {
          where: { active: true },
          orderBy: [{ sortOrder: 'asc' }, { price: 'asc' }, { id: 'asc' }],
          select: { id: true, sku: true, name: true, options: true, price: true, compareAtPrice: true, stock: true },
        },
      },
    })
    if (!p) throw notFound()

    const related = await this.related(p.id, p.subcategory.id, p.subcategory.category.id)
    const specs = [...p.attributes]
      .sort((a, b) => a.attribute.sortOrder - b.attribute.sortOrder || a.attribute.name.localeCompare(b.attribute.name))
      .map((a) => ({
        key: a.attribute.key,
        name: a.attribute.name,
        value: a.attribute.type === 'BOOLEAN' ? optionLabel('BOOLEAN', null, a.value) : a.value,
        unit: a.attribute.unit,
      }))
    const variants: StoreVariant[] = p.variants.map((v) => {
      const o = (v.options ?? {}) as Record<string, unknown>
      const options: StoreVariant['options'] = {}
      for (const k of ['color', 'memory', 'storage'] as const) if (typeof o[k] === 'string' && o[k]) options[k] = o[k] as string
      return {
        id: v.id,
        sku: v.sku,
        name: v.name,
        options,
        price: v.price,
        compareAtPrice: v.compareAtPrice,
        lowStock: lowStock(v.stock),
        inStock: v.stock > 0,
        image: p.images.find((i) => i.variantId === v.id)?.url ?? null,
      }
    })
    return {
      slug: p.slug,
      name: p.name,
      brand: { slug: p.brand.slug, name: p.brand.name, logo: p.brand.logoUrl },
      category: { slug: p.subcategory.category.slug, name: p.subcategory.category.name },
      subcategory: { slug: p.subcategory.slug, name: p.subcategory.name },
      blurb: p.blurb,
      description: p.description,
      badge: p.badge,
      rating: p.rating,
      reviewCount: p.reviewCount,
      images: p.images.map((i) => ({ url: i.url, alt: i.alt, variantId: i.variantId })),
      specs,
      variants,
      model3d: p.model3d,
      variant3d: p.variant3d,
      related,
    }
  }

  /** Other visible products of the same subcategory first, then the same category; best rating first. */
  private async related(productId: string, subcategoryId: string, categoryId: string): Promise<StoreProductCard[]> {
    const where = [VISIBLE_WHERE, Prisma.sql`p."id" <> ${productId}`, Prisma.sql`c."id" = ${categoryId}`]
    const order = Prisma.sql`(s."id" = ${subcategoryId}) DESC, p."rating" DESC, p."reviewCount" DESC, p."slug" ASC`
    const rows = await this.db.$queryRaw<CardRow[]>(cardQuery(where, { order, join: Prisma.empty }, 0, RELATED_LIMIT))
    return rows.map(toCard)
  }

  // ---------- Categories ----------

  async categories(): Promise<{ items: StoreCategory[] }> {
    const [categories, counts] = await Promise.all([
      this.db.category.findMany({
        where: { active: true },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }, { id: 'asc' }],
        select: {
          slug: true,
          name: true,
          description: true,
          imageUrl: true,
          subcategories: {
            where: { active: true },
            orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }, { id: 'asc' }],
            select: { id: true, slug: true, name: true, imageUrl: true },
          },
        },
      }),
      this.db.$queryRaw<{ subId: string; count: number }[]>`
        SELECT s."id" AS "subId", COUNT(*)::int AS "count" ${VISIBLE_FROM} WHERE ${VISIBLE_WHERE} GROUP BY s."id"`,
    ])
    const bySub = new Map(counts.map((r) => [r.subId, r.count]))
    return {
      items: categories.map((c) => {
        const subcategories = c.subcategories.map((s) => ({ slug: s.slug, name: s.name, image: s.imageUrl, productCount: bySub.get(s.id) ?? 0 }))
        return {
          slug: c.slug,
          name: c.name,
          description: c.description,
          image: c.imageUrl,
          productCount: subcategories.reduce((sum, s) => sum + s.productCount, 0),
          subcategories,
        }
      }),
    }
  }

  // ---------- Suggestions ----------

  /** One statement per group; the products use the shop search's every-word matching. */
  async suggest(q: string): Promise<StoreSuggestions> {
    const text = q.trim().slice(0, 100)
    if (text.length < 2) return { products: [], categories: [], brands: [] }
    const words = searchWords(text)
    const prefix = `${escapeLike(text)}%`

    const products = this.db.$queryRaw<StoreSuggestions['products']>`
      WITH hit AS (
        SELECT p."id", p."slug", p."name", b."name" AS "brand", agg."price",
               ROW_NUMBER() OVER (ORDER BY (p."name" ILIKE ${prefix}) DESC, p."featured" DESC, p."rating" DESC, p."slug" ASC)::int AS "ord"
        ${VISIBLE_FROM}
        WHERE ${and([VISIBLE_WHERE, searchCondition(words)!])}
        ORDER BY "ord"
        LIMIT 6
      )
      SELECT h."slug", h."name", h."brand", h."price", (${visibleImagesSql(Prisma.sql`h."id"`, 1)})[1] AS "image"
      FROM hit h ORDER BY h."ord"`

    // A category matches on its own name; a subcategory on "<category> <subcategory>" ("gaming laptops").
    const categories = this.db.$queryRaw<(StoreSuggestions['categories'][number] & { o1: number; o2: number })[]>`
      SELECT * FROM (
        SELECT c."slug", c."name", NULL::text AS "subcategory", NULL::text AS "subcategoryName", c."sortOrder" AS "o1", -1 AS "o2", c."name" AS "n1", '' AS "n2"
        FROM "Category" c
        WHERE c."active" AND ${wordsMatch(Prisma.sql`c."name"`, words)} AND ${visibleProductExists(Prisma.sql`vc."id" = c."id"`)}
        UNION ALL
        SELECT c."slug", c."name", s."slug", s."name", c."sortOrder", s."sortOrder", c."name", s."name"
        FROM "Subcategory" s JOIN "Category" c ON c."id" = s."categoryId"
        WHERE s."active" AND c."active" AND ${wordsMatch(Prisma.sql`(c."name" || ' ' || s."name")`, words)}
          AND ${visibleProductExists(Prisma.sql`vs."id" = s."id"`)}
      ) x
      ORDER BY x."o1", x."n1", x."o2", x."n2"
      LIMIT 4`

    const brands = this.db.$queryRaw<StoreSuggestions['brands']>`
      SELECT b."slug", b."name" FROM "Brand" b
      WHERE ${wordsMatch(Prisma.sql`b."name"`, words)} AND ${visibleProductExists(Prisma.sql`vp."brandId" = b."id"`)}
      ORDER BY (b."name" ILIKE ${prefix}) DESC, b."name", b."slug"
      LIMIT 4`

    const [p, c, b] = await Promise.all([products, categories, brands])
    return {
      products: p.map((r) => ({ slug: r.slug, name: r.name, brand: r.brand, image: r.image ?? null, price: r.price })),
      categories: c.map((r) => ({ slug: r.slug, name: r.name, subcategory: r.subcategory, subcategoryName: r.subcategoryName })),
      brands: b.map((r) => ({ slug: r.slug, name: r.name })),
    }
  }
}
