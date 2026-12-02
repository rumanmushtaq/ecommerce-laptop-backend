import { Injectable } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import type { z } from 'zod'
import { can } from '../shared'
import type { Page, ProductDetail, ProductListItem, SessionUser, VariantDto, productListQuerySchema, productSchema } from '../shared'
import { ApiException } from '../common/api-exception'
import { audit } from '../common/audit'
import { escapeLike, pageOf, parseSort, skipTake } from '../common/list'
import { isUniqueViolation } from '../common/prisma-errors'
import { PrismaService } from '../prisma/prisma.service'
import { missingRef, notFound, slugTaken } from '../catalog/errors'
import { deriveSlug } from '../catalog/slug'
import { parseAttributeValue } from './attribute-values'

type ProductData = z.output<typeof productSchema>
type ProductListQuery = z.output<typeof productListQuerySchema>

const PRODUCT_SORTS = ['name', 'updatedAt', 'priceFrom', 'stock'] as const

const detailInclude = {
  brand: { select: { id: true, name: true } },
  subcategory: { select: { id: true, name: true, category: { select: { id: true, name: true } } } },
  attributes: { include: { attribute: { select: { key: true, name: true, unit: true, sortOrder: true } } } },
  images: { orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }], include: { variant: { select: { sku: true } } } },
  variants: { orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] },
} satisfies Prisma.ProductInclude

type DetailRow = Prisma.ProductGetPayload<{ include: typeof detailInclude }>

const VALIDATION_MESSAGE = 'Please fix the highlighted fields'

function toVariantDto(v: DetailRow['variants'][number], showCosts: boolean): VariantDto {
  return {
    id: v.id,
    sku: v.sku,
    name: v.name,
    options: v.options as VariantDto['options'],
    price: v.price,
    compareAtPrice: v.compareAtPrice,
    ...(showCosts ? { costPrice: v.costPrice } : {}),
    stock: v.stock,
    lowStockAt: v.lowStockAt,
    active: v.active,
  }
}

function toDetail(p: DetailRow, showCosts: boolean): ProductDetail {
  const attributes = [...p.attributes].sort(
    (a, b) => a.attribute.sortOrder - b.attribute.sortOrder || a.attribute.name.localeCompare(b.attribute.name),
  )
  return {
    id: p.id,
    name: p.name,
    slug: p.slug,
    blurb: p.blurb,
    description: p.description,
    status: p.status,
    featured: p.featured,
    badge: p.badge,
    rating: p.rating,
    reviewCount: p.reviewCount,
    brand: p.brand,
    category: p.subcategory.category,
    subcategory: { id: p.subcategory.id, name: p.subcategory.name },
    attributes: attributes.map((a) => ({
      attributeId: a.attributeId,
      key: a.attribute.key,
      name: a.attribute.name,
      value: a.value,
      unit: a.attribute.unit,
    })),
    images: p.images.map((i) => ({
      id: i.id,
      url: i.url,
      publicId: i.publicId,
      alt: i.alt,
      variantSku: i.variant?.sku ?? null,
      sortOrder: i.sortOrder,
    })),
    variants: p.variants.map((v) => toVariantDto(v, showCosts)),
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
  }
}

/** Variant options JSON without empty keys. */
function optionsJson(o: ProductData['variants'][number]['options']): Prisma.InputJsonObject {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Prisma.InputJsonObject
}

interface CheckedRefs {
  attributeRows: { attributeId: string; value: string; numberValue: number | null }[]
}

@Injectable()
export class ProductsService {
  constructor(private readonly db: PrismaService) {}

  // ---------- Reads ----------

  async list(query: ProductListQuery, _viewer: SessionUser): Promise<Page<ProductListItem>> {
    const where: Prisma.Sql[] = [query.status ? Prisma.sql`p."status" = ${query.status}::"ProductStatus"` : Prisma.sql`p."status" <> 'ARCHIVED'`]
    if (query.categoryId) where.push(Prisma.sql`s."categoryId" = ${query.categoryId}`)
    if (query.subcategoryId) where.push(Prisma.sql`p."subcategoryId" = ${query.subcategoryId}`)
    if (query.brandId) where.push(Prisma.sql`p."brandId" = ${query.brandId}`)
    if (query.q) {
      const pattern = `%${escapeLike(query.q)}%`
      where.push(Prisma.sql`(p."name" ILIKE ${pattern} OR b."name" ILIKE ${pattern}
        OR EXISTS (SELECT 1 FROM "Variant" vq WHERE vq."productId" = p."id" AND vq."sku" ILIKE ${pattern}))`)
    }
    if (query.lowStock === true) where.push(Prisma.sql`agg."lowStock"`)
    if (query.lowStock === false) where.push(Prisma.sql`NOT agg."lowStock"`)

    // Per-product variant figures, computed only for the products that match
    const from = Prisma.sql`
      FROM "Product" p
      JOIN "Brand" b ON b."id" = p."brandId"
      JOIN "Subcategory" s ON s."id" = p."subcategoryId"
      JOIN "Category" c ON c."id" = s."categoryId"
      LEFT JOIN LATERAL (
        SELECT COALESCE(MIN(v."price") FILTER (WHERE v."active"), MIN(v."price"), 0)::int AS "priceFrom",
               COALESCE(SUM(v."stock") FILTER (WHERE v."active"), 0)::int AS "stock",
               COALESCE(BOOL_OR(v."active" AND v."stock" <= v."lowStockAt"), false) AS "lowStock",
               COUNT(*)::int AS "variantCount"
        FROM "Variant" v WHERE v."productId" = p."id"
      ) agg ON true
      WHERE ${Prisma.join(where, ' AND ')}`

    const sort = parseSort(query.sort, PRODUCT_SORTS, { field: 'updatedAt', dir: 'desc' })
    const column = {
      name: Prisma.sql`p."name"`,
      updatedAt: Prisma.sql`p."updatedAt"`,
      priceFrom: Prisma.sql`agg."priceFrom"`,
      stock: Prisma.sql`agg."stock"`,
    }[sort.field]
    const dir = Prisma.raw(sort.dir === 'asc' ? 'ASC' : 'DESC')
    const { skip, take } = skipTake(query)

    const [countRows, rows] = await Promise.all([
      this.db.$queryRaw<{ total: number }[]>`SELECT COUNT(*)::int AS "total" ${from}`,
      this.db.$queryRaw<
        {
          id: string
          name: string
          slug: string
          status: ProductListItem['status']
          featured: boolean
          updatedAt: Date
          brandId: string
          brandName: string
          categoryId: string
          categoryName: string
          subcategoryId: string
          subcategoryName: string
          image: string | null
          priceFrom: number
          stock: number
          lowStock: boolean
          variantCount: number
        }[]
      >`
        SELECT p."id", p."name", p."slug", p."status", p."featured", p."updatedAt",
               b."id" AS "brandId", b."name" AS "brandName",
               c."id" AS "categoryId", c."name" AS "categoryName",
               s."id" AS "subcategoryId", s."name" AS "subcategoryName",
               (SELECT i."url" FROM "ProductImage" i WHERE i."productId" = p."id" ORDER BY i."sortOrder", i."id" LIMIT 1) AS "image",
               agg."priceFrom", agg."stock", agg."lowStock", agg."variantCount"
        ${from}
        ORDER BY ${column} ${dir}, p."id" ASC
        OFFSET ${skip} LIMIT ${take}`,
    ])

    const items: ProductListItem[] = rows.map((r) => ({
      id: r.id,
      name: r.name,
      slug: r.slug,
      status: r.status,
      featured: r.featured,
      brand: { id: r.brandId, name: r.brandName },
      category: { id: r.categoryId, name: r.categoryName },
      subcategory: { id: r.subcategoryId, name: r.subcategoryName },
      image: r.image,
      priceFrom: r.priceFrom,
      stock: r.stock,
      lowStock: r.lowStock,
      variantCount: r.variantCount,
      updatedAt: r.updatedAt.toISOString(),
    }))
    return pageOf(items, countRows[0]?.total ?? 0, query)
  }

  async get(id: string, viewer: SessionUser): Promise<ProductDetail> {
    const row = await this.db.product.findUnique({ where: { id }, include: detailInclude })
    if (!row) throw notFound('Product')
    return toDetail(row, can(viewer.role, 'costs.view'))
  }

  // ---------- Checks shared by create and update ----------

  /** Subcategory, brand, attribute values, image→variant links and SKU uniqueness, in that order. */
  private async checkRefs(input: ProductData, productId: string | null): Promise<CheckedRefs> {
    const [subcategory, brand] = await Promise.all([
      this.db.subcategory.findUnique({ where: { id: input.subcategoryId }, select: { categoryId: true } }),
      this.db.brand.findUnique({ where: { id: input.brandId }, select: { id: true } }),
    ])
    const refErrors: Record<string, string> = {}
    if (!subcategory) refErrors.subcategoryId = 'Subcategory not found'
    if (!brand) refErrors.brandId = 'Brand not found'
    const skus = new Set(input.variants.map((v) => v.sku))
    input.images.forEach((img, i) => {
      if (img.variantSku && !skus.has(img.variantSku)) refErrors[`images.${i}.variantSku`] = 'No variant in this product has that SKU'
    })
    if (Object.keys(refErrors).length > 0) throw new ApiException(400, 'VALIDATION', VALIDATION_MESSAGE, refErrors)

    // Attributes must belong to the subcategory's category; values must fit the attribute type
    const attributes = await this.db.attribute.findMany({
      where: { id: { in: input.attributes.map((a) => a.attributeId) } },
      select: { id: true, categoryId: true, type: true, options: true, unit: true },
    })
    const byId = new Map(attributes.map((a) => [a.id, a]))
    const attrErrors: Record<string, string> = {}
    const seen = new Set<string>()
    const attributeRows: CheckedRefs['attributeRows'] = []
    input.attributes.forEach((a, i) => {
      const field = `attributes.${i}.value`
      const attr = byId.get(a.attributeId)
      if (!attr || attr.categoryId !== subcategory!.categoryId) {
        attrErrors[field] = 'This attribute does not belong to the product’s category'
        return
      }
      if (seen.has(a.attributeId)) {
        attrErrors[field] = 'This attribute is listed twice'
        return
      }
      seen.add(a.attributeId)
      const parsed = parseAttributeValue(attr, a.value)
      if (!parsed.ok) attrErrors[field] = parsed.message
      else attributeRows.push({ attributeId: a.attributeId, value: parsed.value, numberValue: parsed.numberValue })
    })
    if (Object.keys(attrErrors).length > 0) {
      throw new ApiException(400, 'INVALID_ATTRIBUTE', 'Some attribute values are not valid', attrErrors)
    }

    // SKUs used by other products
    const clashes = await this.db.variant.findMany({
      where: { sku: { in: [...skus] }, ...(productId ? { productId: { not: productId } } : {}) },
      select: { sku: true },
    })
    if (clashes.length > 0) {
      const taken = new Set(clashes.map((c) => c.sku))
      const fields: Record<string, string> = {}
      input.variants.forEach((v, i) => {
        if (taken.has(v.sku)) fields[`variants.${i}.sku`] = 'Another product already uses this SKU'
      })
      throw new ApiException(409, 'SKU_TAKEN', 'That SKU is already in use', fields)
    }
    return { attributeRows }
  }

  private async productSlug(name: string, slug: string | undefined, exceptId?: string): Promise<string> {
    if (slug === undefined) {
      return deriveSlug(name, 'product', async (prefix) =>
        (await this.db.product.findMany({ where: { slug: { startsWith: prefix } }, select: { slug: true } })).map((r) => r.slug),
      )
    }
    const clash = await this.db.product.findUnique({ where: { slug }, select: { id: true } })
    if (clash && clash.id !== exceptId) throw slugTaken()
    return slug
  }

  private mapUnique(e: unknown): unknown {
    if (isUniqueViolation(e, 'slug')) return slugTaken()
    if (isUniqueViolation(e, 'sku')) return new ApiException(409, 'SKU_TAKEN', 'That SKU is already in use', { variants: 'A SKU is already in use' })
    return e
  }

  /** Images and attribute values for a product, after its variants exist (images link to variants by SKU). */
  private async writeChildren(
    tx: Prisma.TransactionClient,
    productId: string,
    input: ProductData,
    refs: CheckedRefs,
    variantIdBySku: Map<string, string>,
  ): Promise<void> {
    if (refs.attributeRows.length > 0) {
      await tx.productAttributeValue.createMany({ data: refs.attributeRows.map((a) => ({ ...a, productId })) })
    }
    if (input.images.length > 0) {
      await tx.productImage.createMany({
        data: input.images.map((img, i) => ({
          productId,
          url: img.url,
          publicId: img.publicId ?? null,
          alt: img.alt ?? null,
          variantId: img.variantSku ? (variantIdBySku.get(img.variantSku) ?? null) : null,
          sortOrder: i,
        })),
      })
    }
  }

  // ---------- Writes ----------

  async create(input: ProductData, actor: SessionUser): Promise<ProductDetail> {
    const refs = await this.checkRefs(input, null)
    const slug = await this.productSlug(input.name, input.slug)
    const showCosts = can(actor.role, 'costs.view')
    try {
      const row = await this.db.$transaction(async (tx) => {
        const product = await tx.product.create({
          data: {
            subcategoryId: input.subcategoryId,
            brandId: input.brandId,
            name: input.name,
            slug,
            blurb: input.blurb,
            description: input.description ?? null,
            status: input.status,
            featured: input.featured,
            badge: input.badge ?? null,
          },
        })
        // New variants start at stock 0: stock only changes through inventory
        const variants = await tx.variant.createManyAndReturn({
          data: input.variants.map((v, i) => ({
            productId: product.id,
            sku: v.sku,
            name: v.name,
            options: optionsJson(v.options),
            price: v.price,
            compareAtPrice: v.compareAtPrice ?? null,
            costPrice: showCosts ? (v.costPrice ?? 0) : 0,
            lowStockAt: v.lowStockAt,
            active: v.active,
            sortOrder: i,
          })),
          select: { id: true, sku: true },
        })
        await this.writeChildren(tx, product.id, input, refs, new Map(variants.map((v) => [v.sku, v.id])))
        await audit(tx, actor, 'product.create', 'Product', product.id, {
          name: product.name,
          slug,
          status: product.status,
          skus: variants.map((v) => v.sku),
        })
        return tx.product.findUniqueOrThrow({ where: { id: product.id }, include: detailInclude })
      })
      return toDetail(row, showCosts)
    } catch (e) {
      throw this.mapUnique(e)
    }
  }

  /** Full replace: attributes, images and the variant set become exactly what the body says. */
  async update(id: string, input: ProductData, actor: SessionUser): Promise<ProductDetail> {
    const current = await this.db.product.findUnique({
      where: { id },
      select: {
        slug: true,
        variants: {
          select: {
            id: true,
            sku: true,
            _count: { select: { movements: true, orderItems: true, purchaseItems: true } },
          },
        },
      },
    })
    if (!current) throw notFound('Product')

    const existing = new Map(current.variants.map((v) => [v.id, v]))
    const unknown: Record<string, string> = {}
    input.variants.forEach((v, i) => {
      if (v.id !== undefined && !existing.has(v.id)) unknown[`variants.${i}.id`] = 'This variant is not part of the product'
    })
    if (Object.keys(unknown).length > 0) throw new ApiException(400, 'VALIDATION', VALIDATION_MESSAGE, unknown)

    const keptIds = new Set(input.variants.flatMap((v) => (v.id ? [v.id] : [])))
    const removed = current.variants.filter((v) => !keptIds.has(v.id))
    const blocked = removed.filter((v) => v._count.movements + v._count.orderItems + v._count.purchaseItems > 0)
    if (blocked.length > 0) {
      const message = `${blocked.map((v) => v.sku).join(', ')} ${blocked.length === 1 ? 'has' : 'have'} stock history or orders — deactivate instead of removing`
      throw new ApiException(409, 'VARIANT_IN_USE', message, { variants: message })
    }

    const refs = await this.checkRefs(input, id)
    const slug = input.slug === undefined ? current.slug : await this.productSlug(input.name, input.slug, id)
    const showCosts = can(actor.role, 'costs.view')

    try {
      const row = await this.db.$transaction(async (tx) => {
        if (removed.length > 0) await tx.variant.deleteMany({ where: { id: { in: removed.map((v) => v.id) } } })
        await tx.productImage.deleteMany({ where: { productId: id } })
        await tx.productAttributeValue.deleteMany({ where: { productId: id } })

        // Kept variants whose SKU changes get a temporary SKU first, so swapping SKUs never clashes midway
        const renamed = input.variants.filter((v) => v.id && existing.get(v.id)!.sku !== v.sku)
        for (const v of renamed) await tx.variant.update({ where: { id: v.id }, data: { sku: `~${v.id}` } })

        const variantIdBySku = new Map<string, string>()
        for (const [i, v] of input.variants.entries()) {
          const data = {
            sku: v.sku,
            name: v.name,
            options: optionsJson(v.options),
            price: v.price,
            compareAtPrice: v.compareAtPrice ?? null,
            lowStockAt: v.lowStockAt,
            active: v.active,
            sortOrder: i,
          }
          if (v.id) {
            // costPrice from roles without costs.view is ignored: the stored value stays
            await tx.variant.update({ where: { id: v.id }, data: showCosts && v.costPrice !== undefined ? { ...data, costPrice: v.costPrice } : data })
            variantIdBySku.set(v.sku, v.id)
          } else {
            const created = await tx.variant.create({
              data: { ...data, productId: id, costPrice: showCosts ? (v.costPrice ?? 0) : 0 },
              select: { id: true },
            })
            variantIdBySku.set(v.sku, created.id)
          }
        }

        await tx.product.update({
          where: { id },
          data: {
            subcategoryId: input.subcategoryId,
            brandId: input.brandId,
            name: input.name,
            slug,
            blurb: input.blurb,
            description: input.description ?? null,
            status: input.status,
            featured: input.featured,
            badge: input.badge ?? null,
          },
        })
        await this.writeChildren(tx, id, input, refs, variantIdBySku)
        await audit(tx, actor, 'product.update', 'Product', id, {
          name: input.name,
          slug,
          status: input.status,
          skus: input.variants.map((v) => v.sku),
          removedVariants: removed.map((v) => v.sku),
        })
        return tx.product.findUniqueOrThrow({ where: { id }, include: detailInclude })
      })
      return toDetail(row, showCosts)
    } catch (e) {
      throw this.mapUnique(e)
    }
  }

  /** Never hard-deletes: orders and stock history keep pointing at the product. */
  async archive(id: string, actor: SessionUser): Promise<void> {
    const current = await this.db.product.findUnique({ where: { id }, select: { status: true } })
    if (!current) throw notFound('Product')
    if (current.status === 'ARCHIVED') return
    await this.db.$transaction(async (tx) => {
      await tx.product.update({ where: { id }, data: { status: 'ARCHIVED' } })
      await audit(tx, actor, 'product.archive', 'Product', id, { from: current.status })
    })
  }
}
