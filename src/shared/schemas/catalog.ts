import { z } from 'zod'
import { imageRefSchema, listQuerySchema, optionalText, paisaField, queryBoolean, slugField } from './common'

const nameField = z.string().trim().min(2, 'At least 2 characters').max(80, 'At most 80 characters')

// ---------- Categories, subcategories, attributes, brands ----------

const categoryShape = {
  name: nameField,
  slug: slugField.optional().or(z.literal('').transform(() => undefined)),
  description: optionalText(500),
  image: imageRefSchema.nullable().optional(),
  sortOrder: z.number().int().min(0).max(10_000),
  active: z.boolean(),
}
export const categorySchema = z.object({
  ...categoryShape,
  sortOrder: categoryShape.sortOrder.default(0),
  active: categoryShape.active.default(true),
})
export type CategoryInput = z.input<typeof categorySchema>
/** No defaults here: a PATCH must not reset the fields it leaves out. */
export const categoryUpdateSchema = z.object(categoryShape).partial()
export type CategoryUpdateInput = z.input<typeof categoryUpdateSchema>

const subcategoryShape = {
  name: nameField,
  slug: slugField.optional().or(z.literal('').transform(() => undefined)),
  image: imageRefSchema.nullable().optional(),
  sortOrder: z.number().int().min(0).max(10_000),
  active: z.boolean(),
}
export const subcategorySchema = z.object({
  categoryId: z.string().min(1, 'Choose a category'),
  ...subcategoryShape,
  sortOrder: subcategoryShape.sortOrder.default(0),
  active: subcategoryShape.active.default(true),
})
export type SubcategoryInput = z.input<typeof subcategorySchema>
/** No defaults here: a PATCH must not reset the fields it leaves out. */
export const subcategoryUpdateSchema = z.object(subcategoryShape).partial()
export type SubcategoryUpdateInput = z.input<typeof subcategoryUpdateSchema>

export const ATTRIBUTE_TYPES = ['TEXT', 'NUMBER', 'SELECT', 'BOOLEAN'] as const
export const attributeSchema = z
  .object({
    categoryId: z.string().min(1, 'Choose a category'),
    name: z.string().trim().min(1, 'Required').max(60),
    key: z
      .string()
      .trim()
      .regex(/^[a-z][a-z0-9_]{0,39}$/, 'Lower-case letters, numbers and underscores, starting with a letter'),
    type: z.enum(ATTRIBUTE_TYPES),
    unit: optionalText(20),
    options: z.array(z.string().trim().min(1).max(60)).max(100).default([]),
    filterable: z.boolean().default(true),
    sortOrder: z.number().int().min(0).max(10_000).default(0),
  })
  .refine((a) => a.type !== 'SELECT' || a.options.length > 0, { path: ['options'], message: 'Add at least one option' })
export type AttributeInput = z.input<typeof attributeSchema>
export const attributeUpdateSchema = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  unit: optionalText(20),
  options: z.array(z.string().trim().min(1).max(60)).max(100).optional(),
  filterable: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(10_000).optional(),
})
export type AttributeUpdateInput = z.input<typeof attributeUpdateSchema>

export const brandSchema = z.object({
  name: z.string().trim().min(1, 'Required').max(60),
  slug: slugField.optional().or(z.literal('').transform(() => undefined)),
  logo: imageRefSchema.nullable().optional(),
})
export type BrandInput = z.input<typeof brandSchema>
export const brandUpdateSchema = brandSchema.partial()

// ---------- Products ----------

export const PRODUCT_STATUSES = ['DRAFT', 'ACTIVE', 'ARCHIVED'] as const

export const variantInputSchema = z
  .object({
    /** Present when editing an existing variant; omitted for a new one. */
    id: z.string().optional(),
    sku: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9][A-Z0-9-]{1,39}$/, 'Letters, numbers and dashes (2–40)'),
    name: z.string().trim().min(1, 'Required').max(80),
    options: z.object({
      color: optionalText(40),
      memory: optionalText(40),
      storage: optionalText(40),
    }),
    price: paisaField.refine((v) => v > 0, 'Price must be above zero'),
    compareAtPrice: paisaField.nullable().optional(),
    costPrice: paisaField.optional(),
    lowStockAt: z.number().int().min(0).max(10_000).default(3),
    active: z.boolean().default(true),
  })
  .refine((v) => v.compareAtPrice == null || v.compareAtPrice > v.price, {
    path: ['compareAtPrice'],
    message: 'Compare-at price must be higher than the price',
  })

export const productImageInputSchema = imageRefSchema.extend({
  alt: optionalText(120),
  /** SKU of the variant this photo belongs to (matches variants[].sku); omitted = whole product */
  variantSku: z.string().trim().toUpperCase().optional(),
})

export const productSchema = z
  .object({
    subcategoryId: z.string().min(1, 'Choose a subcategory'),
    brandId: z.string().min(1, 'Choose a brand'),
    name: z.string().trim().min(2, 'At least 2 characters').max(120),
    slug: slugField.optional().or(z.literal('').transform(() => undefined)),
    blurb: z.string().trim().min(10, 'At least 10 characters').max(240),
    description: optionalText(5000),
    status: z.enum(PRODUCT_STATUSES).default('DRAFT'),
    featured: z.boolean().default(false),
    badge: optionalText(30),
    attributes: z.array(z.object({ attributeId: z.string().min(1), value: z.string().trim().min(1).max(120) })).max(60).default([]),
    images: z.array(productImageInputSchema).max(20).default([]),
    variants: z.array(variantInputSchema).min(1, 'Add at least one variant').max(50),
  })
  .refine((p) => new Set(p.variants.map((v) => v.sku)).size === p.variants.length, {
    path: ['variants'],
    message: 'Each variant needs its own SKU',
  })
  .refine((p) => p.status !== 'ACTIVE' || p.images.length > 0, { path: ['images'], message: 'Add a photo before publishing' })
export type ProductInput = z.input<typeof productSchema>
export type ProductParsed = z.output<typeof productSchema>

export const productListQuerySchema = listQuerySchema.extend({
  status: z.enum(PRODUCT_STATUSES).optional(),
  categoryId: z.string().optional(),
  subcategoryId: z.string().optional(),
  brandId: z.string().optional(),
  lowStock: queryBoolean,
})
export type ProductListQuery = z.input<typeof productListQuerySchema>

// ---------- Response shapes ----------

export interface CategoryNode {
  id: string
  name: string
  slug: string
  description: string | null
  image: { url: string; publicId: string | null } | null
  sortOrder: number
  active: boolean
  productCount: number
  subcategories: {
    id: string
    name: string
    slug: string
    image: { url: string; publicId: string | null } | null
    sortOrder: number
    active: boolean
    productCount: number
  }[]
}

export interface AttributeDto {
  id: string
  categoryId: string
  name: string
  key: string
  type: (typeof ATTRIBUTE_TYPES)[number]
  unit: string | null
  options: string[]
  filterable: boolean
  sortOrder: number
  usedBy: number
}

export interface BrandDto {
  id: string
  name: string
  slug: string
  logo: { url: string; publicId: string | null } | null
  productCount: number
}

export interface VariantDto {
  id: string
  sku: string
  name: string
  options: { color?: string; memory?: string; storage?: string }
  price: number
  compareAtPrice: number | null
  /** Only for roles with costs.view; otherwise omitted */
  costPrice?: number
  stock: number
  lowStockAt: number
  active: boolean
}

export interface ProductListItem {
  id: string
  name: string
  slug: string
  status: (typeof PRODUCT_STATUSES)[number]
  featured: boolean
  brand: { id: string; name: string }
  category: { id: string; name: string }
  subcategory: { id: string; name: string }
  image: string | null
  priceFrom: number
  stock: number
  lowStock: boolean
  variantCount: number
  updatedAt: string
}

export interface ProductDetail {
  id: string
  name: string
  slug: string
  blurb: string
  description: string | null
  status: (typeof PRODUCT_STATUSES)[number]
  featured: boolean
  badge: string | null
  rating: number
  reviewCount: number
  brand: { id: string; name: string }
  category: { id: string; name: string }
  subcategory: { id: string; name: string }
  attributes: { attributeId: string; key: string; name: string; value: string; unit: string | null }[]
  images: { id: string; url: string; publicId: string | null; alt: string | null; variantSku: string | null; sortOrder: number }[]
  variants: VariantDto[]
  createdAt: string
  updatedAt: string
}
