import { Prisma } from '@prisma/client'
import type { ShopFilters, ShopSort, StoreProductCard } from '../shared'
import { escapeLike } from '../common/list'

/**
 * SQL building blocks for the storefront. Every product query starts from VISIBLE_FROM + VISIBLE_WHERE:
 * an ACTIVE product in an active subcategory of an active category with at least one active variant.
 * Aliases: p (Product), s (Subcategory), c (Category), b (Brand), agg (active-variant figures).
 */
export const VISIBLE_FROM = Prisma.sql`
  FROM "Product" p
  JOIN "Subcategory" s ON s."id" = p."subcategoryId" AND s."active"
  JOIN "Category" c ON c."id" = s."categoryId" AND c."active"
  JOIN "Brand" b ON b."id" = p."brandId"
  JOIN LATERAL (
    SELECT MIN(v."price")::int AS "price",
           COALESCE(SUM(v."stock"), 0)::int AS "stock",
           COUNT(*)::int AS "variantCount",
           (ARRAY_AGG(v."compareAtPrice" ORDER BY v."price", v."sortOrder", v."id"))[1] AS "compareAtPrice",
           (ARRAY_AGG(v."id" ORDER BY (v."stock" > 0) DESC, v."price", v."sortOrder", v."id"))[1] AS "defaultVariantId"
    FROM "Variant" v
    WHERE v."productId" = p."id" AND v."active"
  ) agg ON agg."variantCount" > 0`

export const VISIBLE_WHERE = Prisma.sql`p."status" = 'ACTIVE'`

/** `EXISTS` a visible product matching `extra` (aliases vp, vs, vc). For categories and brands in suggestions. */
export function visibleProductExists(extra: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`EXISTS (
    SELECT 1 FROM "Product" vp
    JOIN "Subcategory" vs ON vs."id" = vp."subcategoryId" AND vs."active"
    JOIN "Category" vc ON vc."id" = vs."categoryId" AND vc."active"
    WHERE vp."status" = 'ACTIVE'
      AND EXISTS (SELECT 1 FROM "Variant" vv WHERE vv."productId" = vp."id" AND vv."active")
      AND ${extra})`
}

export function and(parts: Prisma.Sql[]): Prisma.Sql {
  return parts.length ? Prisma.join(parts, ' AND ') : Prisma.sql`TRUE`
}

// ---------- Search ----------

/** Lower-cased words of a search, at most 8. */
export function searchWords(q: string | undefined): string[] {
  return (q ?? '')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 8)
}

export const likePattern = (word: string) => `%${escapeLike(word)}%`

/** Every word must match the name, brand, blurb, an active variant's SKU or name, or a spec value. */
export function searchCondition(words: string[]): Prisma.Sql | null {
  if (!words.length) return null
  return and(
    words.map((w) => {
      const pat = likePattern(w)
      return Prisma.sql`(p."name" ILIKE ${pat} OR b."name" ILIKE ${pat} OR p."blurb" ILIKE ${pat}
        OR EXISTS (SELECT 1 FROM "Variant" vq WHERE vq."productId" = p."id" AND vq."active" AND (vq."sku" ILIKE ${pat} OR vq."name" ILIKE ${pat}))
        OR EXISTS (SELECT 1 FROM "ProductAttributeValue" aq WHERE aq."productId" = p."id" AND aq."value" ILIKE ${pat}))`
    }),
  )
}

/** Every word must appear in `column` (a trusted SQL expression). */
export function wordsMatch(column: Prisma.Sql, words: string[]): Prisma.Sql {
  return and(words.map((w) => Prisma.sql`${column} ILIKE ${likePattern(w)}`))
}

// ---------- Filters ----------

/**
 * One condition per facet group, so the facets can leave a group's own condition out.
 * `null` = the group is not filtered. Spec conditions only exist when a category is chosen; a key that is not a
 * filterable attribute of that category (or a range on a non-NUMBER attribute) matches everything.
 */
export interface FilterConditions {
  search: Prisma.Sql | null
  category: Prisma.Sql | null
  brand: Prisma.Sql | null
  price: Prisma.Sql | null
  stock: Prisma.Sql | null
  rating: Prisma.Sql | null
  specs: { key: string; sql: Prisma.Sql }[]
}

function specCondition(category: string, key: string, spec: ShopFilters['specs'][string]): Prisma.Sql {
  const attrScope = Prisma.sql`ca."slug" = ${category} AND a."key" = ${key} AND a."filterable"`
  let typeScope = Prisma.sql`TRUE`
  let match: Prisma.Sql
  if ('values' in spec) {
    match = Prisma.sql`pv."value" = ANY(${spec.values}::text[])`
  } else {
    typeScope = Prisma.sql`a."type" = 'NUMBER'`
    const parts = [Prisma.sql`pv."numberValue" IS NOT NULL`]
    if (spec.min !== undefined) parts.push(Prisma.sql`pv."numberValue" >= ${spec.min}::float8`)
    if (spec.max !== undefined) parts.push(Prisma.sql`pv."numberValue" <= ${spec.max}::float8`)
    match = and(parts)
  }
  return Prisma.sql`(
    NOT EXISTS (SELECT 1 FROM "Attribute" a JOIN "Category" ca ON ca."id" = a."categoryId" WHERE ${attrScope} AND ${typeScope})
    OR EXISTS (
      SELECT 1 FROM "ProductAttributeValue" pv
      JOIN "Attribute" a ON a."id" = pv."attributeId"
      JOIN "Category" ca ON ca."id" = a."categoryId"
      WHERE pv."productId" = p."id" AND ${attrScope} AND ${typeScope} AND ${match}))`
}

export function filterConditions(f: ShopFilters): FilterConditions {
  let category: Prisma.Sql | null = null
  if (f.category) {
    category = f.subcategory
      ? Prisma.sql`(c."slug" = ${f.category} AND s."slug" = ${f.subcategory})`
      : Prisma.sql`c."slug" = ${f.category}`
  }
  const price: Prisma.Sql[] = []
  if (f.minPrice !== undefined) price.push(Prisma.sql`agg."price" >= ${f.minPrice}::bigint`)
  if (f.maxPrice !== undefined) price.push(Prisma.sql`agg."price" <= ${f.maxPrice}::bigint`)
  const cat = f.category
  return {
    search: searchCondition(searchWords(f.q)),
    category,
    brand: f.brands.length ? Prisma.sql`b."slug" = ANY(${f.brands}::text[])` : null,
    price: price.length ? and(price) : null,
    stock: f.inStock ? Prisma.sql`agg."stock" > 0` : null,
    rating: f.rating !== undefined ? Prisma.sql`p."rating" >= ${f.rating}::float8` : null,
    specs: cat ? Object.entries(f.specs).map(([key, spec]) => ({ key, sql: specCondition(cat, key, spec) })) : [],
  }
}

/** Every condition, for the product list. */
export function allConditions(fc: FilterConditions): Prisma.Sql[] {
  return [VISIBLE_WHERE, fc.search, fc.category, fc.brand, fc.price, fc.stock, fc.rating, ...fc.specs.map((s) => s.sql)].filter(
    (x): x is Prisma.Sql => x !== null,
  )
}

// ---------- Sorting ----------

const SOLD_JOIN = Prisma.sql`
  LEFT JOIN LATERAL (
    SELECT COALESCE(SUM(oi."quantity"), 0)::int AS "units"
    FROM "OrderItem" oi
    JOIN "Variant" sv ON sv."id" = oi."variantId"
    JOIN "Order" o ON o."id" = oi."orderId"
    WHERE sv."productId" = p."id" AND o."status" <> 'CANCELLED'
  ) sold ON TRUE`

/** ORDER BY for a shop sort, always ending in the slug so pages never repeat or skip; plus any join it needs. */
export function sortSql(sort: ShopSort): { order: Prisma.Sql; join: Prisma.Sql } {
  const none = Prisma.empty
  switch (sort) {
    case 'newest':
      return { order: Prisma.sql`p."createdAt" DESC, p."slug" ASC`, join: none }
    case 'price_asc':
      return { order: Prisma.sql`agg."price" ASC, p."slug" ASC`, join: none }
    case 'price_desc':
      return { order: Prisma.sql`agg."price" DESC, p."slug" ASC`, join: none }
    case 'best_selling':
      return { order: Prisma.sql`sold."units" DESC, p."rating" DESC, p."slug" ASC`, join: SOLD_JOIN }
    case 'top_rated':
      return { order: Prisma.sql`p."rating" DESC, p."reviewCount" DESC, p."slug" ASC`, join: none }
    case 'featured':
    default:
      return { order: Prisma.sql`p."featured" DESC, p."rating" DESC, p."createdAt" DESC, p."slug" ASC`, join: none }
  }
}

// ---------- Cards ----------

/** Up to `limit` photo URLs of a product, leaving out photos tied to an inactive variant. */
export function visibleImagesSql(productId: Prisma.Sql, limit: number): Prisma.Sql {
  return Prisma.sql`ARRAY(
    SELECT i."url" FROM "ProductImage" i
    LEFT JOIN "Variant" iv ON iv."id" = i."variantId"
    WHERE i."productId" = ${productId} AND (i."variantId" IS NULL OR iv."active")
    ORDER BY i."sortOrder", i."id"
    LIMIT ${limit})`
}

/** Card highlights: the first 4 spec values (attribute order) that are short and not BOOLEAN; NUMBER values get their unit. */
const HIGHLIGHT_MAX_LENGTH = 24

export interface CardRow {
  slug: string
  name: string
  blurb: string
  badge: string | null
  rating: number
  reviewCount: number
  brandSlug: string
  brandName: string
  categorySlug: string
  categoryName: string
  subcategorySlug: string
  subcategoryName: string
  price: number
  compareAtPrice: number | null
  stock: number
  variantCount: number
  defaultVariantId: string
  images: string[]
  highlights: string[]
}

/**
 * One statement: the page of visible products matching `where`, in `order`, with photos and highlights
 * looked up only for the rows on the page.
 */
export function cardQuery(where: Prisma.Sql[], sort: { order: Prisma.Sql; join: Prisma.Sql }, skip: number, take: number): Prisma.Sql {
  return Prisma.sql`
    WITH page AS (
      SELECT p."id", p."slug", p."name", p."blurb", p."badge", p."rating", p."reviewCount",
             b."slug" AS "brandSlug", b."name" AS "brandName",
             c."slug" AS "categorySlug", c."name" AS "categoryName",
             s."slug" AS "subcategorySlug", s."name" AS "subcategoryName",
             agg."price", agg."compareAtPrice", agg."stock", agg."variantCount", agg."defaultVariantId",
             ROW_NUMBER() OVER (ORDER BY ${sort.order})::int AS "ord"
      ${VISIBLE_FROM}
      ${sort.join}
      WHERE ${and(where)}
      ORDER BY ${sort.order}
      OFFSET ${skip} LIMIT ${take}
    )
    SELECT pg.*,
           ${visibleImagesSql(Prisma.sql`pg."id"`, 2)} AS "images",
           ARRAY(
             SELECT CASE WHEN a."type" = 'NUMBER' AND a."unit" IS NOT NULL THEN pv."value" || ' ' || a."unit" ELSE pv."value" END
             FROM "ProductAttributeValue" pv
             JOIN "Attribute" a ON a."id" = pv."attributeId"
             WHERE pv."productId" = pg."id" AND a."type" <> 'BOOLEAN' AND char_length(pv."value") <= ${HIGHLIGHT_MAX_LENGTH}
             ORDER BY a."sortOrder", a."name", a."id"
             LIMIT 4
           ) AS "highlights"
    FROM page pg
    ORDER BY pg."ord"`
}

/** Exact stock is only shown when it is 1–5. */
export const lowStock = (stock: number): number | null => (stock >= 1 && stock <= 5 ? stock : null)

export function toCard(r: CardRow): StoreProductCard {
  return {
    slug: r.slug,
    name: r.name,
    brand: { slug: r.brandSlug, name: r.brandName },
    category: { slug: r.categorySlug, name: r.categoryName },
    subcategory: { slug: r.subcategorySlug, name: r.subcategoryName },
    blurb: r.blurb,
    badge: r.badge,
    image: r.images[0] ?? null,
    hoverImage: r.images[1] ?? null,
    price: r.price,
    compareAtPrice: r.compareAtPrice,
    rating: r.rating,
    reviewCount: r.reviewCount,
    inStock: r.stock > 0,
    lowStock: lowStock(r.stock),
    defaultVariantId: r.defaultVariantId,
    variantCount: r.variantCount,
    highlights: r.highlights,
  }
}

