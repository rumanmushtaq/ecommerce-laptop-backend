import { z } from 'zod'
import { listQuerySchema, optionalText, paisaField } from './common'

export const STOCK_MOVEMENT_TYPES = ['PURCHASE', 'SALE', 'ADJUSTMENT', 'RETURN', 'CANCEL_RESTOCK'] as const
export const PURCHASE_ORDER_STATUSES = ['DRAFT', 'ORDERED', 'RECEIVED', 'CANCELLED'] as const

export const stockAdjustmentSchema = z.object({
  variantId: z.string().min(1),
  /** Signed: +5 found in the warehouse, -2 damaged */
  quantity: z
    .number()
    .int('Whole units only')
    .min(-10_000)
    .max(10_000)
    .refine((v) => v !== 0, 'Enter a quantity other than 0'),
  note: z.string().trim().min(3, 'Say why (at least 3 characters)').max(300),
})
export type StockAdjustmentInput = z.input<typeof stockAdjustmentSchema>

export const inventoryQuerySchema = listQuerySchema.extend({
  lowStock: z.coerce.boolean().optional(),
  categoryId: z.string().optional(),
})

export const supplierSchema = z.object({
  name: z.string().trim().min(2, 'At least 2 characters').max(100),
  contactName: optionalText(80),
  phone: optionalText(30),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .max(254)
    .pipe(z.email('Enter a valid email'))
    .optional()
    .or(z.literal('').transform(() => undefined)),
  address: optionalText(300),
  notes: optionalText(1000),
})
export type SupplierInput = z.input<typeof supplierSchema>
export const supplierUpdateSchema = supplierSchema.partial()

export const purchaseOrderItemSchema = z.object({
  variantId: z.string().min(1, 'Choose a product'),
  quantity: z.number().int('Whole units only').min(1, 'At least 1').max(100_000),
  unitCost: paisaField,
})

export const purchaseOrderSchema = z
  .object({
    supplierId: z.string().min(1, 'Choose a supplier'),
    notes: optionalText(1000),
    items: z.array(purchaseOrderItemSchema).min(1, 'Add at least one item').max(200),
  })
  .refine((po) => new Set(po.items.map((i) => i.variantId)).size === po.items.length, {
    path: ['items'],
    message: 'Each product variant only once',
  })
export type PurchaseOrderInput = z.input<typeof purchaseOrderSchema>

export interface InventoryRow {
  variantId: string
  sku: string
  variantName: string
  productId: string
  productName: string
  category: string
  image: string | null
  stock: number
  lowStockAt: number
  lowStock: boolean
  /** costs.view only */
  costPrice?: number
  updatedAt: string
}

export interface StockMovementDto {
  id: string
  type: (typeof STOCK_MOVEMENT_TYPES)[number]
  quantity: number
  /** costs.view only */
  unitCost?: number | null
  note: string | null
  reference: { kind: 'order' | 'purchase' | 'return'; id: string; number: string | null } | null
  by: { id: string; name: string } | null
  createdAt: string
  /** Stock right after this movement */
  balance: number
}

export interface SupplierDto {
  id: string
  name: string
  contactName: string | null
  phone: string | null
  email: string | null
  address: string | null
  notes: string | null
  purchaseCount: number
  createdAt: string
}

export interface PurchaseOrderDto {
  id: string
  number: string
  status: (typeof PURCHASE_ORDER_STATUSES)[number]
  supplier: { id: string; name: string }
  notes: string | null
  /** costs.view only */
  total?: number
  itemCount: number
  unitCount: number
  orderedAt: string | null
  receivedAt: string | null
  createdAt: string
  items: {
    id: string
    variantId: string
    sku: string
    productName: string
    variantName: string
    quantity: number
    /** costs.view only */
    unitCost?: number
  }[]
}
