import { randomUUID } from 'node:crypto'
import { Injectable } from '@nestjs/common'
import type { Prisma } from '@prisma/client'
import type { z } from 'zod'
import type { ImportResult, SessionUser, importProductSchema } from '../shared'
import { firstFreeSlug, slugify } from '../catalog/slug'
import { ApiException } from '../common/api-exception'
import { audit } from '../common/audit'
import { isUniqueViolation } from '../common/prisma-errors'
import { PrismaService } from '../prisma/prisma.service'

type ImportRow = z.output<typeof importProductSchema>

@Injectable()
export class ProductImportService {
  constructor(private readonly db: PrismaService) {}

  async check(skus: string[]): Promise<{ existing: string[] }> {
    const rows = await this.db.variant.findMany({ where: { sku: { in: skus } }, select: { sku: true } })
    return { existing: rows.map((r) => r.sku) }
  }

  /** One transaction per request: a batch is added completely or not at all, so sending it again is always safe. */
  async run(rows: ImportRow[], actor: SessionUser): Promise<ImportResult> {
    const wanted = [...new Set(rows.map((r) => r.subcategoryId))]
    const known = new Set((await this.db.subcategory.findMany({ where: { id: { in: wanted } }, select: { id: true } })).map((s) => s.id))
    const lost = rows.findIndex((r) => !known.has(r.subcategoryId))
    if (lost >= 0) {
      throw new ApiException(400, 'VALIDATION', 'A category in this sheet no longer exists. Upload the sheet again.', {
        [`products.${lost}.subcategoryId`]: 'Subcategory not found',
      })
    }

    const skipped = (await this.check(rows.map((r) => r.sku))).existing
    const taken = new Set(skipped)
    const fresh = rows.filter((r) => !taken.has(r.sku))
    if (fresh.length === 0) return { created: 0, published: 0, skipped }

    try {
      const published = await this.db.$transaction((tx) => this.write(tx, fresh, actor), { timeout: 30_000 })
      return { created: fresh.length, published, skipped }
    } catch (e) {
      if (isUniqueViolation(e)) throw new ApiException(409, 'IMPORT_CLASH', 'Someone else changed the catalog at the same time. Please try again.')
      throw e
    }
  }

  private async write(tx: Prisma.TransactionClient, rows: ImportRow[], actor: SessionUser): Promise<number> {
    const brandIds = await this.brands(tx, rows)
    const bases = rows.map((r) => slugify(r.name) || 'product')
    const slugs = new Set(
      (await tx.product.findMany({ where: { OR: [...new Set(bases)].map((b) => ({ slug: { startsWith: b } })) }, select: { slug: true } })).map((p) => p.slug),
    )

    const products: Prisma.ProductCreateManyInput[] = []
    const variants: Prisma.VariantCreateManyInput[] = []
    const images: Prisma.ProductImageCreateManyInput[] = []
    const movements: Prisma.StockMovementCreateManyInput[] = []
    rows.forEach((r, i) => {
      const [productId, variantId] = [randomUUID(), randomUUID()]
      const slug = firstFreeSlug(bases[i]!, slugs)
      slugs.add(slug)
      const status = r.price !== null && r.images.length > 0 ? 'ACTIVE' : 'DRAFT'
      products.push({
        id: productId,
        subcategoryId: r.subcategoryId,
        brandId: brandIds.get(r.brand.toLowerCase())!,
        name: r.name,
        slug,
        blurb: r.blurb,
        description: r.description ?? null,
        status,
      })
      // No price yet: 0 on a hidden draft; the editor asks for a real price before it can be saved
      variants.push({
        id: variantId,
        productId,
        sku: r.sku,
        name: 'Standard',
        options: {},
        price: r.price ?? 0,
        compareAtPrice: r.price === null ? null : (r.compareAtPrice ?? null),
        stock: r.stock,
      })
      r.images.forEach((url, sortOrder) => images.push({ productId, url, alt: r.name, sortOrder }))
      // Stock always equals the sum of its movements
      if (r.stock > 0) movements.push({ variantId, type: 'ADJUSTMENT', quantity: r.stock, note: 'Opening stock (sheet import)', userId: actor.id })
    })
    await tx.product.createMany({ data: products })
    await tx.variant.createMany({ data: variants })
    await tx.productImage.createMany({ data: images })
    await tx.stockMovement.createMany({ data: movements })
    await audit(tx, actor, 'product.import', 'Product', products[0]!.id!, { count: rows.length, skus: rows.map((r) => r.sku) })
    return products.filter((p) => p.status === 'ACTIVE').length
  }

  /** Lower-case brand name → id. Brands are matched whatever the capitals; missing ones are created. */
  private async brands(tx: Prisma.TransactionClient, rows: ImportRow[]): Promise<Map<string, string>> {
    const all = await tx.brand.findMany({ select: { id: true, name: true, slug: true } })
    const ids = new Map(all.map((b) => [b.name.toLowerCase(), b.id]))
    const slugs = new Set(all.map((b) => b.slug))
    for (const { brand } of rows) {
      if (ids.has(brand.toLowerCase())) continue
      const slug = firstFreeSlug(slugify(brand) || 'brand', slugs)
      slugs.add(slug)
      const { id } = await tx.brand.create({ data: { name: brand, slug }, select: { id: true } })
      ids.set(brand.toLowerCase(), id)
    }
    return ids
  }
}
