import { Injectable } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import type { FacetOption, ShopFilters, StoreFacets } from '../shared'
import { PrismaService } from '../prisma/prisma.service'
import { VISIBLE_FROM, VISIBLE_WHERE, and, filterConditions } from './store-sql'

type Group = 'category' | 'brand' | 'price' | 'stock' | 'rating' | 'specs'
type AttributeType = StoreFacets['specs'][number]['type']

const RATINGS = [5, 4, 3, 2, 1] as const

/**
 * Disjunctive facet counts. A CTE `m` holds every visible product that matches the search, with one boolean per
 * filter group (fc category, fb brand, fp price, fs stock, fr rating, fx0… one per spec key). Each facet then counts
 * the rows where every flag except its own group's is true — four grouped statements, no per-row queries.
 */
@Injectable()
export class StoreFacetsService {
  constructor(private readonly db: PrismaService) {}

  async facets(f: ShopFilters): Promise<StoreFacets> {
    const fc = filterConditions(f)
    const flag = (sql: Prisma.Sql | null) => sql ?? Prisma.sql`TRUE`
    const specFlags = fc.specs.map((s, i) => Prisma.sql`${s.sql} AS ${Prisma.raw(`"fx${i}"`)}`)
    const cte = Prisma.sql`
      WITH m AS MATERIALIZED (
        SELECT p."id", p."brandId", s."id" AS "subId", agg."price", agg."stock", p."rating",
               ${flag(fc.category)} AS "fc", ${flag(fc.brand)} AS "fb", ${flag(fc.price)} AS "fp",
               ${flag(fc.stock)} AS "fs", ${flag(fc.rating)} AS "fr"
               ${specFlags.length ? Prisma.sql`, ${Prisma.join(specFlags, ', ')}` : Prisma.empty}
        ${VISIBLE_FROM}
        WHERE ${and([VISIBLE_WHERE, ...(fc.search ? [fc.search] : [])])}
      )`

    /** Every flag except those of the omitted groups. */
    const match = (...omit: Group[]) => {
      const parts: Prisma.Sql[] = []
      if (!omit.includes('category')) parts.push(Prisma.sql`m."fc"`)
      if (!omit.includes('brand')) parts.push(Prisma.sql`m."fb"`)
      if (!omit.includes('price')) parts.push(Prisma.sql`m."fp"`)
      if (!omit.includes('stock')) parts.push(Prisma.sql`m."fs"`)
      if (!omit.includes('rating')) parts.push(Prisma.sql`m."fr"`)
      if (!omit.includes('specs')) fc.specs.forEach((_, i) => parts.push(Prisma.raw(`m."fx${i}"`)))
      return and(parts)
    }

    const ratingCounts = RATINGS.map(
      (n) => Prisma.sql`COUNT(*) FILTER (WHERE ${match('rating')} AND m."rating" >= ${n}::float8)::int AS ${Prisma.raw(`"r${n}"`)}`,
    )
    const summaryQuery = this.db.$queryRaw<Record<string, number | null>[]>`
      ${cte}
      SELECT COUNT(*) FILTER (WHERE ${match()})::int AS "total",
             MIN(m."price") FILTER (WHERE ${match('price')}) AS "priceMin",
             MAX(m."price") FILTER (WHERE ${match('price')}) AS "priceMax",
             COUNT(*) FILTER (WHERE ${match('stock')} AND m."stock" > 0)::int AS "inStock",
             ${Prisma.join(ratingCounts, ', ')}
      FROM m`

    // Spec filters only make sense inside a category, so the category counts ignore them too.
    const categoryQuery = this.db.$queryRaw<{ slug: string; name: string; subSlug: string; subName: string; count: number }[]>`
      ${cte}
      SELECT c."slug", c."name", s."slug" AS "subSlug", s."name" AS "subName",
             COUNT(m."id") FILTER (WHERE ${match('category', 'specs')})::int AS "count"
      FROM "Category" c
      JOIN "Subcategory" s ON s."categoryId" = c."id" AND s."active"
      LEFT JOIN m ON m."subId" = s."id"
      WHERE c."active"
      GROUP BY c."id", s."id"
      ORDER BY c."sortOrder", c."name", c."id", s."sortOrder", s."name", s."id"`

    const brandQuery = this.db.$queryRaw<{ slug: string; name: string; count: number }[]>`
      ${cte}
      SELECT b."slug", b."name", COUNT(m."id") FILTER (WHERE ${match('brand')})::int AS "count"
      FROM "Brand" b
      LEFT JOIN m ON m."brandId" = b."id"
      GROUP BY b."id"
      HAVING COUNT(m."id") FILTER (WHERE ${match('brand')}) > 0 OR b."slug" = ANY(${f.brands}::text[])
      ORDER BY b."name", b."slug"`

    const specQuery = f.category ? this.specRows(cte, f.category, fc.specs.map((s) => s.key), match('specs')) : Promise.resolve([])

    const [[summary], categoryRows, brandRows, specRows] = await Promise.all([summaryQuery, categoryQuery, brandQuery, specQuery])

    return {
      categories: this.categoryTree(categoryRows, f),
      brands: brandRows.map((b) => ({ slug: b.slug, value: b.slug, label: b.name, count: b.count })),
      price: summary.priceMin === null || summary.priceMax === null ? null : { min: Number(summary.priceMin), max: Number(summary.priceMax) },
      inStock: summary.inStock ?? 0,
      ratings: RATINGS.map((rating) => ({ rating, count: summary[`r${rating}`] ?? 0 })).filter((r) => r.count > 0 || r.rating === f.rating),
      specs: f.category ? this.specFacets(specRows, f) : [],
      total: summary.total ?? 0,
    }
  }

  /** One row per (filterable attribute of the category, value); attributes with no values come back once with value NULL. */
  private specRows(cte: Prisma.Sql, category: string, selectedKeys: string[], others: Prisma.Sql) {
    // A spec's own counts ignore its own filter but respect every other spec filter.
    const otherSpecs = selectedKeys.map((key, i) => Prisma.sql`(a."key" = ${key} OR ${Prisma.raw(`m."fx${i}"`)})`)
    return this.db.$queryRaw<SpecRow[]>`
      ${cte}
      SELECT a."key", a."name", a."type"::text AS "type", a."unit", a."options",
             x."value", x."count", x."nmin", x."nmax"
      FROM "Attribute" a
      JOIN "Category" ca ON ca."id" = a."categoryId"
      LEFT JOIN LATERAL (
        SELECT pv."value", COUNT(*)::int AS "count", MIN(pv."numberValue") AS "nmin", MAX(pv."numberValue") AS "nmax"
        FROM "ProductAttributeValue" pv
        JOIN m ON m."id" = pv."productId"
        WHERE pv."attributeId" = a."id"
          AND ${others}
          AND ${and(otherSpecs)}
        GROUP BY pv."value"
      ) x ON TRUE
      WHERE ca."slug" = ${category} AND ca."active" AND a."filterable"
      ORDER BY a."sortOrder", a."name", a."id", x."value"`
  }

  private categoryTree(rows: { slug: string; name: string; subSlug: string; subName: string; count: number }[], f: ShopFilters): StoreFacets['categories'] {
    const out: StoreFacets['categories'] = []
    for (const r of rows) {
      let cat = out.at(-1)
      if (!cat || cat.slug !== r.slug) {
        cat = { slug: r.slug, name: r.name, count: 0, subcategories: [] }
        out.push(cat)
      }
      cat.count += r.count
      const selected = f.category === r.slug && f.subcategory === r.subSlug
      if (r.count > 0 || selected) cat.subcategories.push({ slug: r.subSlug, name: r.subName, count: r.count })
    }
    return out.filter((c) => c.count > 0 || c.slug === f.category)
  }

  private specFacets(rows: SpecRow[], f: ShopFilters): StoreFacets['specs'] {
    const byKey = new Map<string, { head: SpecRow; values: SpecRow[] }>()
    for (const r of rows) {
      const entry = byKey.get(r.key) ?? { head: r, values: [] }
      byKey.set(r.key, entry)
      if (r.value !== null && r.count !== null && r.count > 0) entry.values.push(r)
    }
    const out: StoreFacets['specs'] = []
    for (const { head, values } of byKey.values()) {
      const type = head.type as AttributeType
      const selected = f.specs[head.key]
      const label = (value: string) => optionLabel(type, head.unit, value)
      const options: (FacetOption & { order: number; n: number | null })[] = values.map((v) => ({
        value: v.value!,
        label: label(v.value!),
        count: v.count!,
        order: (head.options ?? []).indexOf(v.value!),
        n: v.nmin,
      }))
      if (selected && 'values' in selected) {
        for (const value of selected.values) {
          if (!options.some((o) => o.value === value)) options.push({ value, label: label(value), count: 0, order: Number.MAX_SAFE_INTEGER, n: null })
        }
      }
      options.sort((a, b) => {
        if (type === 'SELECT') {
          const oa = a.order < 0 ? Number.MAX_SAFE_INTEGER - 1 : a.order
          const ob = b.order < 0 ? Number.MAX_SAFE_INTEGER - 1 : b.order
          if (oa !== ob) return oa - ob
        }
        if (a.n !== null && b.n !== null && a.n !== b.n) return a.n - b.n
        if ((a.n === null) !== (b.n === null)) return a.n === null ? 1 : -1
        return a.value.localeCompare(b.value)
      })
      let range: { min: number; max: number } | null = null
      if (type === 'NUMBER') {
        const mins = values.map((v) => v.nmin).filter((n): n is number => n !== null)
        const maxs = values.map((v) => v.nmax).filter((n): n is number => n !== null)
        if (mins.length && maxs.length) range = { min: Math.min(...mins), max: Math.max(...maxs) }
      }
      if (!options.length && !range && !selected) continue
      out.push({
        key: head.key,
        name: head.name,
        type,
        unit: head.unit,
        options: options.map(({ value, label: l, count }) => ({ value, label: l, count })),
        range,
      })
    }
    return out
  }
}

interface SpecRow {
  key: string
  name: string
  type: string
  unit: string | null
  options: string[] | null
  value: string | null
  count: number | null
  nmin: number | null
  nmax: number | null
}

/** Display text for a spec value: Yes/No for BOOLEAN, "16 inch" for NUMBER with a unit. */
export function optionLabel(type: AttributeType, unit: string | null, value: string): string {
  if (type === 'BOOLEAN') return value === 'true' ? 'Yes' : value === 'false' ? 'No' : value
  if (type === 'NUMBER' && unit) return `${value} ${unit}`
  return value
}
