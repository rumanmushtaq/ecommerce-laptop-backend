import { Injectable } from '@nestjs/common'
import type { Prisma } from '@prisma/client'
import type { z } from 'zod'
import type { CategoryNode, SessionUser, categorySchema, categoryUpdateSchema, subcategorySchema, subcategoryUpdateSchema } from '../shared'
import { audit, changes } from '../common/audit'
import { isUniqueViolation } from '../common/prisma-errors'
import { PrismaService } from '../prisma/prisma.service'
import { categoryNodeInclude, toCategoryNode } from './catalog.mappers'
import { inUse, missingRef, notFound, slugTaken } from './errors'
import { deriveSlug } from './slug'

type CategoryData = z.output<typeof categorySchema>
type CategoryPatch = z.output<typeof categoryUpdateSchema>
type SubcategoryData = z.output<typeof subcategorySchema>
type SubcategoryPatch = z.output<typeof subcategoryUpdateSchema>
type ImageInput = { url: string; publicId?: string } | null | undefined

/** `image` → the two columns: null clears, undefined leaves them alone. */
function imageColumns(image: ImageInput): { imageUrl?: string | null; imagePublicId?: string | null } {
  if (image === undefined) return {}
  if (image === null) return { imageUrl: null, imagePublicId: null }
  return { imageUrl: image.url, imagePublicId: image.publicId ?? null }
}

@Injectable()
export class CategoriesService {
  constructor(private readonly db: PrismaService) {}

  async list(): Promise<{ items: CategoryNode[] }> {
    const rows = await this.db.category.findMany({
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      include: categoryNodeInclude,
    })
    return { items: rows.map(toCategoryNode) }
  }

  private async node(id: string, db: Prisma.TransactionClient = this.db): Promise<CategoryNode> {
    return toCategoryNode(await db.category.findUniqueOrThrow({ where: { id }, include: categoryNodeInclude }))
  }

  private async categorySlug(name: string, slug: string | undefined, exceptId?: string): Promise<string> {
    if (slug === undefined) {
      return deriveSlug(name, 'category', async (prefix) =>
        (await this.db.category.findMany({ where: { slug: { startsWith: prefix } }, select: { slug: true } })).map((r) => r.slug),
      )
    }
    const clash = await this.db.category.findUnique({ where: { slug }, select: { id: true } })
    if (clash && clash.id !== exceptId) throw slugTaken()
    return slug
  }

  async create(input: CategoryData, actor: SessionUser): Promise<CategoryNode> {
    const slug = await this.categorySlug(input.name, input.slug)
    try {
      return await this.db.$transaction(async (tx) => {
        const row = await tx.category.create({
          data: {
            name: input.name,
            slug,
            description: input.description ?? null,
            sortOrder: input.sortOrder,
            active: input.active,
            ...imageColumns(input.image),
          },
        })
        await audit(tx, actor, 'category.create', 'Category', row.id, { name: row.name, slug })
        return this.node(row.id, tx)
      })
    } catch (e) {
      if (isUniqueViolation(e, 'slug')) throw slugTaken()
      throw e
    }
  }

  async update(id: string, input: CategoryPatch, actor: SessionUser): Promise<CategoryNode> {
    const current = await this.db.category.findUnique({ where: { id } })
    if (!current) throw notFound('Category')
    const data: Prisma.CategoryUpdateInput = { ...imageColumns(input.image) }
    if (input.name !== undefined) data.name = input.name
    if (input.slug !== undefined && input.slug !== current.slug) data.slug = await this.categorySlug(current.name, input.slug, id)
    // An emptied text field arrives as a present key with value undefined: clear it
    if ('description' in input) data.description = input.description ?? null
    if (input.sortOrder !== undefined) data.sortOrder = input.sortOrder
    if (input.active !== undefined) data.active = input.active
    try {
      return await this.db.$transaction(async (tx) => {
        await tx.category.update({ where: { id }, data })
        await audit(tx, actor, 'category.update', 'Category', id, changes(input))
        return this.node(id, tx)
      })
    } catch (e) {
      if (isUniqueViolation(e, 'slug')) throw slugTaken()
      throw e
    }
  }

  async remove(id: string, actor: SessionUser): Promise<void> {
    const current = await this.db.category.findUnique({ where: { id }, include: { _count: { select: { subcategories: true } } } })
    if (!current) throw notFound('Category')
    if (current._count.subcategories > 0) throw inUse('Remove or move its subcategories first')
    await this.db.$transaction(async (tx) => {
      await tx.category.delete({ where: { id } })
      await audit(tx, actor, 'category.delete', 'Category', id, { name: current.name, slug: current.slug })
    })
  }

  // ---------- Subcategories ----------

  private async subcategorySlug(categoryId: string, name: string, slug: string | undefined, exceptId?: string): Promise<string> {
    if (slug === undefined) {
      return deriveSlug(name, 'subcategory', async (prefix) =>
        (
          await this.db.subcategory.findMany({ where: { categoryId, slug: { startsWith: prefix } }, select: { slug: true } })
        ).map((r) => r.slug),
      )
    }
    const clash = await this.db.subcategory.findUnique({ where: { categoryId_slug: { categoryId, slug } }, select: { id: true } })
    if (clash && clash.id !== exceptId) throw slugTaken()
    return slug
  }

  async createSubcategory(input: SubcategoryData, actor: SessionUser): Promise<CategoryNode> {
    const category = await this.db.category.findUnique({ where: { id: input.categoryId }, select: { id: true } })
    if (!category) throw missingRef('categoryId', 'Category not found')
    const slug = await this.subcategorySlug(input.categoryId, input.name, input.slug)
    try {
      return await this.db.$transaction(async (tx) => {
        const row = await tx.subcategory.create({
          data: {
            categoryId: input.categoryId,
            name: input.name,
            slug,
            sortOrder: input.sortOrder,
            active: input.active,
            ...imageColumns(input.image),
          },
        })
        await audit(tx, actor, 'subcategory.create', 'Subcategory', row.id, { categoryId: input.categoryId, name: row.name, slug })
        return this.node(input.categoryId, tx)
      })
    } catch (e) {
      if (isUniqueViolation(e, 'slug')) throw slugTaken()
      throw e
    }
  }

  async updateSubcategory(id: string, input: SubcategoryPatch, actor: SessionUser): Promise<CategoryNode> {
    const current = await this.db.subcategory.findUnique({ where: { id } })
    if (!current) throw notFound('Subcategory')
    const data: Prisma.SubcategoryUpdateInput = { ...imageColumns(input.image) }
    if (input.name !== undefined) data.name = input.name
    if (input.slug !== undefined && input.slug !== current.slug) {
      data.slug = await this.subcategorySlug(current.categoryId, current.name, input.slug, id)
    }
    if (input.sortOrder !== undefined) data.sortOrder = input.sortOrder
    if (input.active !== undefined) data.active = input.active
    try {
      return await this.db.$transaction(async (tx) => {
        await tx.subcategory.update({ where: { id }, data })
        await audit(tx, actor, 'subcategory.update', 'Subcategory', id, changes(input))
        return this.node(current.categoryId, tx)
      })
    } catch (e) {
      if (isUniqueViolation(e, 'slug')) throw slugTaken()
      throw e
    }
  }

  async removeSubcategory(id: string, actor: SessionUser): Promise<void> {
    const current = await this.db.subcategory.findUnique({ where: { id }, include: { _count: { select: { products: true } } } })
    if (!current) throw notFound('Subcategory')
    if (current._count.products > 0) throw inUse('This subcategory still has products (archived ones count too)')
    await this.db.$transaction(async (tx) => {
      await tx.subcategory.delete({ where: { id } })
      await audit(tx, actor, 'subcategory.delete', 'Subcategory', id, { categoryId: current.categoryId, name: current.name })
    })
  }
}
