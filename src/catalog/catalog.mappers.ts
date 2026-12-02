import type { Attribute, Brand, Category, Subcategory } from '@prisma/client'
import type { AttributeDto, BrandDto, CategoryNode } from '../shared'

type ImageCols = { imageUrl: string | null; imagePublicId: string | null }

export function imageOf(row: ImageCols): { url: string; publicId: string | null } | null {
  return row.imageUrl ? { url: row.imageUrl, publicId: row.imagePublicId } : null
}

/** Prisma include that loads everything toCategoryNode needs (product counts without loading products). */
export const categoryNodeInclude = {
  subcategories: {
    orderBy: [{ sortOrder: 'asc' as const }, { name: 'asc' as const }],
    include: { _count: { select: { products: true } } },
  },
}

export type CategoryWithSubs = Category & { subcategories: (Subcategory & { _count: { products: number } })[] }

export function toCategoryNode(c: CategoryWithSubs): CategoryNode {
  const subcategories = c.subcategories.map((s) => ({
    id: s.id,
    name: s.name,
    slug: s.slug,
    image: imageOf(s),
    sortOrder: s.sortOrder,
    active: s.active,
    productCount: s._count.products,
  }))
  return {
    id: c.id,
    name: c.name,
    slug: c.slug,
    description: c.description,
    image: imageOf(c),
    sortOrder: c.sortOrder,
    active: c.active,
    productCount: subcategories.reduce((sum, s) => sum + s.productCount, 0),
    subcategories,
  }
}

export function toAttributeDto(a: Attribute & { _count: { values: number } }): AttributeDto {
  return {
    id: a.id,
    categoryId: a.categoryId,
    name: a.name,
    key: a.key,
    type: a.type,
    unit: a.unit,
    options: a.options,
    filterable: a.filterable,
    sortOrder: a.sortOrder,
    usedBy: a._count.values,
  }
}

export function toBrandDto(b: Brand & { _count: { products: number } }): BrandDto {
  return {
    id: b.id,
    name: b.name,
    slug: b.slug,
    logo: b.logoUrl ? { url: b.logoUrl, publicId: b.logoPublicId } : null,
    productCount: b._count.products,
  }
}
