import { z } from 'zod'
import { phoneField } from './account'
import { emailField } from './auth'
import { listQuerySchema, optionalText, paisaField, queryBoolean } from './common'

// ---------- Status rules (API enforces them; admin UI uses them to offer the next steps) ----------

export const ORDER_STATUSES = ['PENDING', 'CONFIRMED', 'PACKED', 'SHIPPED', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED', 'RETURNED'] as const
export type OrderStatus = (typeof ORDER_STATUSES)[number]
export const PAYMENT_STATUSES = ['UNPAID', 'PAID', 'REFUNDED'] as const
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number]
export const RETURN_STATUSES = ['REQUESTED', 'APPROVED', 'REJECTED', 'RECEIVED', 'REFUNDED'] as const
export type ReturnStatus = (typeof RETURN_STATUSES)[number]

export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  PENDING: 'Order placed',
  CONFIRMED: 'Confirmed',
  PACKED: 'Packed',
  SHIPPED: 'Shipped',
  OUT_FOR_DELIVERY: 'Out for delivery',
  DELIVERED: 'Delivered',
  CANCELLED: 'Cancelled',
  RETURNED: 'Returned',
}

/** Moves an admin may make by hand. RETURNED is set by the returns flow, never directly. */
export const ORDER_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  PENDING: ['CONFIRMED', 'CANCELLED'],
  CONFIRMED: ['PACKED', 'CANCELLED'],
  PACKED: ['SHIPPED', 'CANCELLED'],
  SHIPPED: ['OUT_FOR_DELIVERY', 'DELIVERED'],
  OUT_FOR_DELIVERY: ['DELIVERED'],
  DELIVERED: [],
  CANCELLED: [],
  RETURNED: [],
}
export const canMoveOrder = (from: OrderStatus, to: OrderStatus) => ORDER_TRANSITIONS[from].includes(to)

/** The happy path shown as the tracking timeline. */
export const ORDER_PROGRESS: OrderStatus[] = ['PENDING', 'CONFIRMED', 'PACKED', 'SHIPPED', 'OUT_FOR_DELIVERY', 'DELIVERED']

/** Days after delivery during which a shopper may ask for a return. */
export const RETURN_WINDOW_DAYS = 30

export const PROVINCES = [
  'Punjab',
  'Sindh',
  'Khyber Pakhtunkhwa',
  'Balochistan',
  'Islamabad Capital Territory',
  'Gilgit-Baltistan',
  'Azad Kashmir',
] as const

export const COURIERS = ['TCS', 'Leopards', 'M&P', 'Trax', 'PostEx', 'Call Courier', 'BlueEx', 'Own rider'] as const

// ---------- Checkout (public) ----------

export const shippingAddressSchema = z.object({
  name: z.string().trim().min(2, 'At least 2 characters').max(80),
  phone: phoneField,
  email: emailField.optional().or(z.literal('').transform(() => undefined)),
  address: z.string().trim().min(10, 'House, street and area (at least 10 characters)').max(300),
  city: z.string().trim().min(2, 'Enter your city').max(60),
  province: z.enum(PROVINCES, 'Choose your province'),
  postalCode: z
    .string()
    .trim()
    .regex(/^\d{5}$/, '5 digits')
    .optional()
    .or(z.literal('').transform(() => undefined)),
})
export type ShippingAddressInput = z.input<typeof shippingAddressSchema>

export const checkoutSchema = shippingAddressSchema.extend({
  note: optionalText(500),
  promoCode: z
    .string()
    .trim()
    .toUpperCase()
    .max(40)
    .optional()
    .or(z.literal('').transform(() => undefined)),
  lines: z
    .array(z.object({ variantId: z.string().min(1).max(40), quantity: z.number().int().min(1).max(9) }))
    .min(1, 'Your bag is empty')
    .max(50),
  /** Total the shopper saw (paisa). If the server's total differs, it answers 409 PRICE_CHANGED with a fresh quote. */
  expectedTotal: paisaField,
})
export type CheckoutInput = z.input<typeof checkoutSchema>

export const promoCheckSchema = z.object({
  code: z.string().trim().toUpperCase().min(1).max(40),
  subtotal: paisaField,
})

export interface CheckoutQuote {
  lines: { variantId: string; productName: string; variantName: string; sku: string; image: string | null; price: number; quantity: number; lineTotal: number }[]
  subtotal: number
  discount: number
  shippingFee: number
  total: number
  promo: { code: string; description: string } | null
  /** Rs amount still needed for free delivery (0 when already free) */
  freeShippingGap: number
}

export interface CheckoutResult {
  number: string
  total: number
  /** /track?number=…#phone=… — the shopper can open it without signing in (the phone stays in the #fragment) */
  trackUrl: string
}

// ---------- Tracking (public) ----------

export const trackQuerySchema = z.object({
  number: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^NX-\d{5,}$/, 'Order numbers look like NX-10042'),
  phone: phoneField,
})
export type TrackQuery = z.input<typeof trackQuerySchema>

export interface TrackingView {
  number: string
  status: OrderStatus
  paymentStatus: PaymentStatus
  placedAt: string
  courier: string | null
  trackingNumber: string | null
  /** Shopper-visible events only, oldest first */
  events: { status: OrderStatus; note: string | null; at: string }[]
  items: { id: string; productName: string; variantName: string; image: string | null; quantity: number; unitPrice: number; lineTotal: number; returnableQuantity: number }[]
  subtotal: number
  discount: number
  shippingFee: number
  total: number
  /** "House 12, Street 4, DHA … " shortened; city and province in full */
  shipTo: { name: string; addressHint: string; city: string; province: string }
  canRequestReturn: boolean
  returns: { id: string; status: ReturnStatus; createdAt: string; refundAmount: number }[]
}

// ---------- Returns ----------

export const returnRequestSchema = z.object({
  number: trackQuerySchema.shape.number,
  phone: phoneField,
  reason: z.string().trim().min(10, 'Tell us what went wrong (at least 10 characters)').max(1000),
  items: z
    .array(z.object({ orderItemId: z.string().min(1), quantity: z.number().int().min(1).max(9) }))
    .min(1, 'Choose at least one item'),
})
export type ReturnRequestInput = z.input<typeof returnRequestSchema>

export const returnDecisionSchema = z.object({ note: optionalText(500) })
export const returnReceiveSchema = z.object({
  /** per return item: put back in stock? (damaged items: false) */
  items: z.array(z.object({ returnItemId: z.string().min(1), restock: z.boolean() })).min(1),
  note: optionalText(500),
})
export const returnRefundSchema = z.object({ amount: paisaField.refine((v) => v > 0, 'Enter the amount refunded'), note: optionalText(500) })

export interface ReturnDto {
  id: string
  status: ReturnStatus
  reason: string
  refundAmount: number
  createdAt: string
  resolvedAt: string | null
  order: { id: string; number: string; total: number; status: OrderStatus }
  customer: { id: string; name: string; phone: string }
  items: { id: string; orderItemId: string; productName: string; variantName: string; sku: string; quantity: number; unitPrice: number; restock: boolean }[]
  /** Suggested refund: unit price × quantity of the returned items (paisa) */
  suggestedRefund: number
}

export const returnListQuerySchema = listQuerySchema.extend({ status: z.enum(RETURN_STATUSES).optional() })

// ---------- Admin orders ----------

export const orderListQuerySchema = listQuerySchema.extend({
  status: z.enum(ORDER_STATUSES).optional(),
  paymentStatus: z.enum(PAYMENT_STATUSES).optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  customerId: z.string().optional(),
  hasReturn: queryBoolean,
})
export type OrderListQuery = z.input<typeof orderListQuerySchema>

export const orderStatusUpdateSchema = z
  .object({
    status: z.enum(ORDER_STATUSES),
    note: optionalText(500),
    visibleToCustomer: z.boolean().default(true),
    courier: optionalText(60),
    trackingNumber: optionalText(80),
  })
  .refine((v) => v.status !== 'SHIPPED' || (v.courier && v.trackingNumber), {
    path: ['trackingNumber'],
    message: 'Courier and tracking number are needed to mark as shipped',
  })
export type OrderStatusUpdateInput = z.input<typeof orderStatusUpdateSchema>

export const orderNoteSchema = z.object({ note: z.string().trim().min(1).max(500), visibleToCustomer: z.boolean().default(false) })

export interface OrderListItem {
  id: string
  number: string
  status: OrderStatus
  paymentStatus: PaymentStatus
  customer: { id: string; name: string; phone: string }
  city: string
  itemCount: number
  total: number
  hasOpenReturn: boolean
  createdAt: string
}

export interface OrderDetail {
  id: string
  number: string
  status: OrderStatus
  paymentStatus: PaymentStatus
  allowedNext: OrderStatus[]
  customer: { id: string; name: string; phone: string; email: string | null; orderCount: number; hasAccount: boolean }
  shipping: { name: string; phone: string; email: string | null; address: string; city: string; province: string; postalCode: string | null }
  customerNote: string | null
  courier: string | null
  trackingNumber: string | null
  items: { id: string; variantId: string; productName: string; variantName: string; sku: string; image: string | null; unitPrice: number; quantity: number; lineTotal: number; returnedQuantity: number; unitCost?: number }[]
  subtotal: number
  discount: number
  discountCode: string | null
  shippingFee: number
  total: number
  /** costs.view only */
  profit?: number
  events: { id: string; status: OrderStatus; note: string | null; visibleToCustomer: boolean; by: { id: string; name: string } | null; at: string }[]
  returns: { id: string; status: ReturnStatus; refundAmount: number; createdAt: string }[]
  createdAt: string
  updatedAt: string
}

// ---------- Customers ----------

export const customerListQuerySchema = listQuerySchema.extend({ hasAccount: queryBoolean })

export interface CustomerListItem {
  id: string
  name: string
  phone: string
  email: string | null
  hasAccount: boolean
  orderCount: number
  /** paisa, delivered + in-progress orders, excluding cancelled and refunded amounts */
  totalSpent: number
  lastOrderAt: string | null
  createdAt: string
}

export interface CustomerDetail extends CustomerListItem {
  emailVerified: boolean
  averageOrder: number
  addresses: { address: string; city: string; province: string; postalCode: string | null; lastUsedAt: string }[]
  orders: OrderListItem[]
}

// ---------- Shopper's own orders ----------

export interface ShopperOrder {
  number: string
  status: OrderStatus
  total: number
  itemCount: number
  firstItem: { productName: string; image: string | null } | null
  placedAt: string
}
